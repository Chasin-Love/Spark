/**
 * Layer 5: ProxyChannel -- automatic service proxies (the killer feature)
 *
 * The key abstraction behind VS Code developer productivity.
 *
 * Without ProxyChannel you hand-write an IServerChannel per service:
 *   class FileServiceChannel implements IServerChannel {
 *     call(ctx, command, arg) {
 *       switch (command) {
 *         case 'readFile': return this.service.readFile(arg[0]);
 *         case 'writeFile': return this.service.writeFile(arg[0], arg[1]);
 *         // ... every method mapped by hand
 *       }
 *     }
 *   }
 *
 * With ProxyChannel it takes one line:
 *   const channel = ProxyChannel.fromService(fileService);
 *   // automatically maps every method to call and every on* event to listen
 *
 * The client side is one line too:
 *   const fileService = ProxyChannel.toService<IFileService>(channel);
 *   await fileService.readFile(uri);  // just like calling a local method!
 *
 * How it works:
 * - fromService: walks the service's properties; methods -> call, on* events -> listen
 * - toService: uses an ES6 Proxy to intercept property access and dispatch to call/listen
 */

import { Event, Emitter, IDisposable, DisposableStore } from "./foundation.js";
import { IChannel, IServerChannel } from "./channels.js";

// ============================================================================
// ProxyChannel
// ============================================================================

export namespace ProxyChannel {
  /**
 * Server side: automatically wraps a service object as an IServerChannel
   *
 * Conventions:
 * - A property starting with on + an uppercase letter is an event (e.g. onDidChange)
 * - One starting with onDynamic + uppercase is a dynamic event (a method returning an event)
 * - Other methods are RPC methods
   */
  export function fromService<TContext>(
    service: unknown,
    disposables?: DisposableStore,
  ): IServerChannel<TContext> {
    const handler = service as { [key: string]: unknown };

    // Pre-cache and buffer all events
    const eventMap = new Map<string, Event<unknown>>();
    for (const key in handler) {
      if (isEvent(key) && !isDynamicEvent(key) && typeof handler[key] === "function") {
        // Buffer events: even with no subscribers, events are not lost
        eventMap.set(key, bufferEvent(handler[key] as Event<unknown>));
      }
    }

    return {
      listen<T>(_ctx: TContext, event: string, arg?: any): Event<T> {
        // Check the cache first
        const cached = eventMap.get(event);
        if (cached) {
          return cached as Event<T>;
        }

        const target = handler[event];
        if (typeof target === "function") {
          // Dynamic events: onDynamicXxx(arg) returns an Event
          if (isDynamicEvent(event)) {
            return target.call(handler, arg);
          }
          // Lazily discovered events (a Proxy service may not show up in for-in)
          if (isEvent(event)) {
            eventMap.set(event, bufferEvent(handler[event] as Event<unknown>));
            return eventMap.get(event) as Event<T>;
          }
        }

        throw new Error(`Event not found: ${event}`);
      },

      call<T>(_ctx: TContext, command: string, args?: any[]): Promise<T> {
        const target = handler[command];
        if (typeof target === "function") {
          let result = target.apply(handler, args || []);
          if (!(result instanceof Promise)) {
            result = Promise.resolve(result);
          }
          return result;
        }
        throw new Error(proxyMethodNotFoundMessage(command));
      },
    };
  }

  /**
 * Client side: wraps an IChannel into a type-safe service object
   *
 * Uses an ES6 Proxy to intercept all property access:
 * - accessing on* -> channel.listen(propKey)
 * - accessing anything else -> returns a function that becomes channel.call(propKey, args) when invoked
   */
  export function toService<T extends object>(
    channel: IChannel,
    options?: { context?: unknown },
  ): T {
    return new Proxy({} as T, {
      get(target: T, propKey: PropertyKey, receiver: object) {
        // React dev mode, logging tools and browser runtimes probe built-in properties like Symbol / then on objects.
        // The old code treated every unknown property as an RPC member: reading Symbol.toStringTag threw outright,
        // and reading then misjudged a plain service as a thenable, blowing up the remote workspace on re-render after picking a directory.
        // Such runtime-probe properties should fall back to plain object semantics, not go through RPC.
        if (typeof propKey === "symbol") {
          return Reflect.get(target as object, propKey, receiver);
        }

        if (typeof propKey === "string") {
          if (propKey === "then") {
            return undefined;
          }

          // Dynamic events
          if (isDynamicEvent(propKey)) {
            return (arg: unknown) => channel.listen(propKey, arg);
          }

          // Regular events
          if (isEvent(propKey)) {
            return channel.listen(propKey);
          }

          // Method calls
          return async (...args: unknown[]) => {
            // Optional: inject context as the first argument
            const methodArgs = options?.context !== undefined ? [options.context, ...args] : args;
            return channel.call(propKey, methodArgs);
          };
        }

        return Reflect.get(target as object, propKey, receiver);
      },
    });
  }
}

// ============================================================================
// Helper functions
// ============================================================================

/** Matches the onXxx event naming convention */
function isEvent(name: string): boolean {
  return (
    name.length >= 3 &&
    name[0] === "o" &&
    name[1] === "n" &&
    name.charCodeAt(2) >= 65 && // A
    name.charCodeAt(2) <= 90
  ); // Z
}

/** Matches the onDynamicXxx dynamic-event naming convention */
function isDynamicEvent(name: string): boolean {
  return (
    name.length >= 10 &&
    name.startsWith("onDynamic") &&
    name.charCodeAt(9) >= 65 &&
    name.charCodeAt(9) <= 90
  );
}

/**
 * Buffered events: events fired before anyone subscribed are not lost.
 * With no subscribers events queue up; they flush as soon as one arrives.
 */
function bufferEvent<T>(event: Event<T>): Event<T> {
  let buffer: T[] = [];
  let flushing = false;
  let listener: IDisposable | undefined;

  const emitter = new Emitter<T>({
    onWillAddFirstListener: () => {
      listener = event((e) => {
        if (flushing) {
          emitter.fire(e);
        } else {
          buffer.push(e);
        }
      });
    },
    onDidRemoveLastListener: () => {
      listener?.dispose();
      listener = undefined;
      buffer = [];
    },
  });

  // Once a subscriber arrives, flush the buffer first
  const originalEvent = emitter.event;
  return (listener_fn) => {
    const disposable = originalEvent(listener_fn);
    if (!flushing) {
      flushing = true;
      for (const item of buffer) {
        emitter.fire(item);
      }
      buffer = [];
    }
    return disposable;
  };
}

/** The error ProxyChannel throws for an unknown method; across IPC only the message survives. */
export function proxyMethodNotFoundMessage(command: string): string {
  return `Method not found: ${command}`;
}

/**
 * Tells whether the peer doesn't know a method (an older Host / Source lacking a newly added one).
 * An old peer only throws this fixed message with no structured error code, so it must be matched exactly.
 */
export function isProxyMethodNotFoundError(error: unknown, command: string): boolean {
  return error instanceof Error && error.message === proxyMethodNotFoundMessage(command);
}

import { randomUUID } from "node:crypto";
import { Emitter, type Event } from "@spark/rpc";
import {
  ExtensionError,
  NOTIFICATION_DAILY_LIMIT,
  NOTIFICATION_MIN_INTERVAL_MS,
  extensionGlobalId,
  findStaticView,
  type ExtensionGrantState,
  type ExtensionStaticTable,
  type NotificationsShowInput,
  type NotificationsShowResult,
} from "@spark/shared/extension-host";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type {
  ExtensionNotificationAck,
  ExtensionNotificationRequest,
} from "#src/extensions/views/contract.js";

// The segment of the notifications.show capability in the Window Host (docs/plugins/extension-host.md section 18.1 H8):
//   the gateway has checked the notifications tier -> detail page switch (muted) -> limit (rate-limited) -> ask the Renderer (settings page switch, preload,
//   Main's focus and platform checks) -> counted toward the limit only if shown is true in the receipt.
// Calls of the same plugin are serialized: when two arrive at once, they will not both pass '1 per 60 seconds'. The limit is only in memory and is reset when the Window Host restarts.
// With no window listening it is host-unavailable; when the last listener unsubscribes, in-flight requests fail together, without a timeout. The log does not record the title or body.

export interface NotificationRelay {
  readonly onRequests: Event<ExtensionNotificationRequest>;
  show(pluginId: string, input: NotificationsShowInput): Promise<NotificationsShowResult>;
  ack(ack: ExtensionNotificationAck): void;
  dispose(): void;
}

/** The local date (the same convention as the audit file): the limit counts within the same day of the local date. */
function localDay(time: number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

export function createNotificationRelay(deps: {
  staticTable(): ExtensionStaticTable;
  grantState(pluginId: string): ExtensionGrantState | undefined;
  logger: Pick<ServiceLogger, "info">;
  now?: () => number;
}): NotificationRelay {
  const now = deps.now ?? Date.now;
  const pending = new Map<
    string,
    { resolve(result: NotificationsShowResult): void; reject(error: Error): void; pluginId: string }
  >();
  /** The times each plugin actually popped up (within the last day). */
  const shownAt = new Map<string, number[]>();
  /** The serial chain of each plugin. */
  const chains = new Map<string, Promise<unknown>>();
  const requests = new Emitter<ExtensionNotificationRequest>({
    onDidRemoveLastListener: () => {
      for (const entry of pending.values()) {
        entry.reject(new ExtensionError("host-unavailable", "no window is listening"));
      }
      pending.clear();
    },
  });
  let listeners = 0;
  const countedRequests: Event<ExtensionNotificationRequest> = (listener) => {
    listeners += 1;
    const subscription = requests.event(listener);
    let disposed = false;
    return {
      dispose() {
        if (disposed) return;
        disposed = true;
        listeners -= 1;
        subscription.dispose();
      },
    };
  };

  const limited = (pluginId: string): boolean => {
    const current = now();
    const today = localDay(current);
    const times = (shownAt.get(pluginId) ?? []).filter((time) => localDay(time) === today);
    shownAt.set(pluginId, times);
    const last = times.at(-1);
    return (
      (last !== undefined && current - last < NOTIFICATION_MIN_INTERVAL_MS) ||
      times.length >= NOTIFICATION_DAILY_LIMIT
    );
  };

  const run = async (
    pluginId: string,
    input: NotificationsShowInput,
  ): Promise<NotificationsShowResult> => {
    const table = deps.staticTable();
    const plugin = table.plugins.find((candidate) => candidate.pluginId === pluginId);
    const viewId = input.target ? extensionGlobalId(pluginId, input.target.view) : undefined;
    if (viewId && findStaticView(table, viewId)?.pluginId !== pluginId) {
      throw new ExtensionError("not-declared", `view is not declared: ${input.target!.view}`);
    }
    const finish = (result: NotificationsShowResult) => {
      deps.logger.info(
        undefined,
        `notifications.show plugin=${pluginId} shown=${result.shown}${result.reason ? ` reason=${result.reason}` : ""}`,
      );
      return result;
    };
    if (deps.grantState(pluginId)?.notificationsEnabled === false) {
      return finish({ shown: false, reason: "muted" });
    }
    if (limited(pluginId)) return finish({ shown: false, reason: "rate-limited" });
    if (listeners === 0) throw new ExtensionError("host-unavailable", "no window is listening");
    const requestId = randomUUID();
    const result = await new Promise<NotificationsShowResult>((resolve, reject) => {
      pending.set(requestId, { resolve, reject, pluginId });
      requests.fire({
        requestId,
        pluginId,
        pluginName: plugin?.name ?? pluginId,
        title: input.title,
        body: input.body,
        ...(viewId ? { viewId } : {}),
      });
    });
    if (result.shown) shownAt.set(pluginId, [...(shownAt.get(pluginId) ?? []), now()]);
    return finish(result);
  };

  return {
    onRequests: countedRequests,
    show(pluginId, input) {
      const previous = chains.get(pluginId) ?? Promise.resolve();
      const next = previous.catch(() => undefined).then(() => run(pluginId, input));
      chains.set(pluginId, next);
      void next
        .finally(() => {
          if (chains.get(pluginId) === next) chains.delete(pluginId);
        })
        .catch(() => undefined);
      return next;
    },
    ack(ack) {
      const entry = pending.get(ack.requestId);
      if (!entry) return;
      pending.delete(ack.requestId);
      entry.resolve(ack.result);
    },
    dispose() {
      for (const entry of pending.values()) {
        entry.reject(new ExtensionError("host-unavailable", "extensions service disposed"));
      }
      pending.clear();
      requests.dispose();
    },
  };
}

/**
 * Layer 6: Remote remote-connection abstraction
 *
 * This layer lets VS Code connect to filesystems inside SSH, Docker and WSL.
 *
 * Core idea:
 * 1. RemoteAuthority: a string like "ssh+myserver" identifying the remote environment
 * 2. RemoteAuthorityResolver: registered by extensions, resolves the authority into an actual connection address
 * 3. RemoteSocketFactory: creates different sockets per connection type
 * 4. URITransformer: translates file paths between client and server
 *
 * Connection setup flow:
 *   authority "ssh+myserver"
 *       ↓ (RemoteAuthorityResolver)
 *   { host: "1.2.3.4", port: 8080, token: "xxx" }
 *       ↓ (RemoteSocketFactory)
 *   ISocket (TCP/WebSocket)
 *       ↓ (PersistentProtocol)
 *   IMessagePassingProtocol (with ACK + reconnect)
 *       ↓ (IPCClient)
 *   The remote channels are callable now!
 */

import { Emitter, IDisposable, toDisposable } from "./foundation.js";
import { ISocket } from "./protocol.js";
import { PersistentProtocol } from "./persistent-protocol.js";
import { IPCClient } from "./ipc.js";

// ============================================================================
// Remote Authority
// ============================================================================

/**
 * Remote connection types
 */
export enum RemoteConnectionType {
  WebSocket = 0,
  Managed = 1,
}

/**
 * WebSocket connection: connects directly to host:port
 */
export class WebSocketRemoteConnection {
  readonly type = RemoteConnectionType.WebSocket;
  constructor(
    public readonly host: string,
    public readonly port: number,
  ) {}

  toString(): string {
    return `WebSocket(${this.host}:${this.port})`;
  }
}

/**
 * Managed connection: references an established connection by ID (e.g. tunnel)
 */
export class ManagedRemoteConnection {
  readonly type = RemoteConnectionType.Managed;
  constructor(public readonly id: number) {}

  toString(): string {
    return `Managed(${this.id})`;
  }
}

export type RemoteConnection = WebSocketRemoteConnection | ManagedRemoteConnection;

/** A resolved remote address */
export interface ResolvedAuthority {
  readonly authority: string;
  readonly connectTo: RemoteConnection;
  readonly connectionToken: string | undefined;
}

// ============================================================================
// Remote Authority Resolver
// ============================================================================

/**
 * IRemoteAuthorityResolver resolves an authority string into an actual connection address.
 *
 * In VS Code this interface is implemented by the remote extensions:
 * - The Remote-SSH extension registers the "ssh" resolver
 * - The Remote-WSL extension registers the "wsl" resolver
 * - The Dev Containers extension registers the "dev-container" resolver
 *
 * Each remote type knows how to resolve its own authority and return a connectable address.
 */
export interface IRemoteAuthorityResolver {
  resolve(authority: string): Promise<ResolvedAuthority>;
}

/**
 * RemoteAuthorityResolverService manages multiple resolvers
 */
export class RemoteAuthorityResolverService {
  private resolvers = new Map<string, IRemoteAuthorityResolver>();

  /** Registers a resolver for an authority type */
  registerResolver(type: string, resolver: IRemoteAuthorityResolver): IDisposable {
    this.resolvers.set(type, resolver);
    return toDisposable(() => this.resolvers.delete(type));
  }

  /**
 * Resolves an authority
 * @param authority e.g. "ssh+myserver", "wsl+Ubuntu"
   */
  async resolveAuthority(authority: string): Promise<ResolvedAuthority> {
    // Extract the type from the authority: ssh+myserver -> ssh
    const plusIndex = authority.indexOf("+");
    const type = plusIndex >= 0 ? authority.substring(0, plusIndex) : authority;

    const resolver = this.resolvers.get(type);
    if (!resolver) {
      throw new Error(`No resolver registered for remote type: ${type}`);
    }

    return resolver.resolve(authority);
  }
}

// ============================================================================
// Remote Socket Factory
// ============================================================================

/**
 * ISocketFactory creates socket connections of a specific type
 */
export interface ISocketFactory<T extends RemoteConnectionType = RemoteConnectionType> {
  supports(connectTo: RemoteConnection & { type: T }): boolean;
  connect(connectTo: RemoteConnection & { type: T }, path: string, query: string): Promise<ISocket>;
}

/**
 * RemoteSocketFactoryService manages socket factories for the different connection types.
 *
 * Design pattern: strategy
 * - Node.js registers NodeSocketFactory (TCP socket)
 * - Browsers register BrowserSocketFactory (WebSocket)
 * - Each RemoteConnectionType may have multiple factories, chosen via supports()
 */
export class RemoteSocketFactoryService {
  private readonly factories: Map<RemoteConnectionType, ISocketFactory[]> = new Map();

  register<T extends RemoteConnectionType>(type: T, factory: ISocketFactory<T>): IDisposable {
    if (!this.factories.has(type)) {
      this.factories.set(type, []);
    }
    this.factories.get(type)!.push(factory as ISocketFactory);
    return toDisposable(() => {
      const list = this.factories.get(type);
      if (list) {
        const idx = list.indexOf(factory as ISocketFactory);
        if (idx >= 0) {
          list.splice(idx, 1);
        }
      }
    });
  }

  async connect(connectTo: RemoteConnection, path: string, query: string): Promise<ISocket> {
    const factories = this.factories.get(connectTo.type) || [];
    const factory = factories.find((f) => f.supports(connectTo as any));
    if (!factory) {
      throw new Error(`No socket factory found for ${connectTo}`);
    }
    return factory.connect(connectTo as any, path, query);
  }
}

// ============================================================================
// URI Transformer
// ============================================================================

/**
 * URI transformer -- translates file paths between client and server.
 *
 * The problem:
 * - The client identifies a remote file as vscode-remote://ssh+myserver/home/user/file.txt
 * - The server (on the remote machine) operates on the real file as file:///home/user/file.txt
 *
 * Translation rules:
 *   Client -> Server:
 *     vscode-remote://authority/path → file:///path
 *     file:///local/path → vscode-local:///local/path
 *
 *   Server -> Client:
 *     file:///path → vscode-remote://authority/path
 *     vscode-local:///local/path → file:///local/path
 */
export interface IURITransformer {
  /** Client URI -> Server URI */
  transformIncoming(uri: SimpleURI): SimpleURI;
  /** Server URI -> Client URI */
  transformOutgoing(uri: SimpleURI): SimpleURI;
}

/** Simplified URI representation */
export interface SimpleURI {
  scheme: string;
  authority: string;
  path: string;
}

/**
 * Creates a URI transformer
 * @param remoteAuthority the remote authority string, e.g. "ssh+myserver"
 */
export function createURITransformer(remoteAuthority: string): IURITransformer {
  return {
    transformIncoming(uri: SimpleURI): SimpleURI {
      // vscode-remote://authority/path → file:///path
      if (uri.scheme === "vscode-remote" && uri.authority === remoteAuthority) {
        return { scheme: "file", authority: "", path: uri.path };
      }
      // file:///local → vscode-local:///local
      if (uri.scheme === "file") {
        return { scheme: "vscode-local", authority: "", path: uri.path };
      }
      return uri;
    },

    transformOutgoing(uri: SimpleURI): SimpleURI {
      // file:///path → vscode-remote://authority/path
      if (uri.scheme === "file") {
        return { scheme: "vscode-remote", authority: remoteAuthority, path: uri.path };
      }
      // vscode-local:///local → file:///local
      if (uri.scheme === "vscode-local") {
        return { scheme: "file", authority: "", path: uri.path };
      }
      return uri;
    },
  };
}

// ============================================================================
// Remote Agent Connection -- ties all Remote abstractions together
// ============================================================================

/**
 * Reconnect strategy
 */
const RECONNECT_DELAYS = [0, 5, 5, 10, 10, 10, 10, 10, 30]; // seconds

export interface RemoteConnectionState {
  type: "connected" | "reconnecting" | "disconnected";
}

/**
 * RemoteAgentConnection is the full lifecycle manager of a remote connection.
 *
 * It ties together every Remote-layer abstraction:
 * 1. Resolves the address with RemoteAuthorityResolver
 * 2. Builds the socket with RemoteSocketFactory
 * 3. Adds reliability with PersistentProtocol
 * 4. Wraps it as an IPCClient for upper layers
 * 5. Auto-reconnects after disconnects
 */
export class RemoteAgentConnection implements IDisposable {
  private protocol: PersistentProtocol | null = null;
  private client: IPCClient<string> | null = null;

  private readonly _onDidStateChange = new Emitter<RemoteConnectionState>();
  readonly onDidStateChange = this._onDidStateChange.event;

  constructor(
    private readonly authority: string,
    private readonly resolverService: RemoteAuthorityResolverService,
    private readonly socketFactory: RemoteSocketFactoryService,
  ) {}

  /**
   * Connects and returns an IPCClient
   */
  async connect(): Promise<IPCClient<string>> {
    // Step 1: Resolve the authority
    const resolved = await this.resolverService.resolveAuthority(this.authority);

    // Step 2: Build the socket
    const query = resolved.connectionToken ? `token=${resolved.connectionToken}` : "";
    const socket = await this.socketFactory.connect(resolved.connectTo, "/", query);

    // Step 3: Wrap with PersistentProtocol (adds ACK + reconnect)
    this.protocol = new PersistentProtocol(socket);

    // Step 4: Wrap as IPCClient
    this.client = new IPCClient(this.protocol, this.authority);

    // Step 5: Watch for disconnects, trigger reconnect
    this.protocol.onSocketClose(() => {
      this._onDidStateChange.fire({ type: "reconnecting" });
      this.reconnect(resolved, 0);
    });

    this._onDidStateChange.fire({ type: "connected" });
    return this.client;
  }

  private async reconnect(resolved: ResolvedAuthority, attempt: number): Promise<void> {
    if (attempt >= RECONNECT_DELAYS.length) {
      this._onDidStateChange.fire({ type: "disconnected" });
      return;
    }

    const delay = RECONNECT_DELAYS[attempt] * 1000;
    await new Promise((r) => setTimeout(r, delay));

    try {
      const query = resolved.connectionToken ? `token=${resolved.connectionToken}` : "";
      const newSocket = await this.socketFactory.connect(resolved.connectTo, "/", query);

      // Swap in the new socket; PersistentProtocol replays unacknowledged messages automatically
      this.protocol!.replaceSocket(newSocket);
      this._onDidStateChange.fire({ type: "connected" });
    } catch {
      this.reconnect(resolved, attempt + 1);
    }
  }

  dispose(): void {
    this.client?.dispose();
    this.protocol?.dispose();
    this._onDidStateChange.dispose();
  }
}

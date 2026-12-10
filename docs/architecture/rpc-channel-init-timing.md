# RPC Channel initialization timing and the "Unknown channel" problem

## Symptom

In Remote mode, opening the window errors:

```
[DirectoryBrowser] failed to get system info: Unknown channel: Channel name 'system'
timed out after 1000ms
```

## ChannelClient state transitions

```
Uninitialized ──[on Initialize(200)]──→ Idle ──[send request]──→ Idle (stays)
```

- **Uninitialized**: the server Initialize has not arrived yet; all requests auto-queue (`whenInitialized()`) and never time out
- **Idle**: Initialize received; requests go out immediately

## Full communication flow

### Local mode (working)

```
Main Process                    Host Utility Process              Renderer
───────────                     ─────────────────                 ────────
fork host process ──────────→
                                parentPort.on("message")
                                  new ChannelServer()
                                  ├── sends Initialize immediately ──────────→ Initialize received
                                  ├── state → Idle                   ChannelClient: Uninitialized → Idle
                                  │
                                  createLocalServices()  (sync)
                                  exposeOnChannelServer()  (sync)
                                  registers file/system/terminal/...
                                                                     DirectoryBrowser mounts
                                                                     useEffect → systemService.info()
                                                                     RPC request sent ← ─ ─ ─ ─ ─ ─ ─ ─ ─
                                                                  ← ─ system channel already registered, handled directly
                                                                     result returned ──────────────────────→
```

**No problem**: after `Initialize` is sent, `registerChannel` runs synchronously right away. When the renderer receives `Initialize` and sends requests, the channels are already registered.

### Remote mode (buggy)

```
Main Process                    Host Utility Process              Renderer
───────────                     ─────────────────                 ────────
fork host process ──────────→
                                parentPort.on("message")
                                  new ChannelServer()
                                  ├── sends Initialize immediately ──────────→ Initialize received
                                  │                                 ChannelClient: Uninitialized → Idle
                                  │
                                  await setupRemoteConnection()     DirectoryBrowser mounts
                                    (SSH connect, maybe 2~5 s)        useEffect → systemService.info()
                                  │                                 RPC request sent ─ ─ ─ ─ ─ ─ ─ ─ ─ →
                                  │                                 system channel does not exist!
                                  │                                 enters the pendingRequests queue
                                  │                                 a 1000ms timeout timer is set
                                  │
                                  │                                 ─── after 1000ms ───
                                  │                                 timeout! error:
                                  │                                 "Unknown channel: 'system'"
                                  │
                                  ... SSH still connecting ...
                                  │
                                  services.exposeOnChannelServer()
                                  registerChannel("system", ...)    ← too late, the request already timed out
```

**Root cause**: `ChannelServer` sends `Initialize` at construction, so the renderer thinks the server is ready and sends requests immediately. But SSH has not finished connecting, the `system` channel is not registered yet, and the 1000ms timeout fires.

### Remote mode after the fix

```
Main Process                    Host Utility Process              Renderer
───────────                     ─────────────────                 ────────
fork host process ──────────→
                                parentPort.on("message")
                                  new ChannelServer(deferInit=true)
                                  ├── does not send Initialize
                                  │                                 ChannelClient: stays Uninitialized
                                  │
                                  await setupRemoteConnection()
                                    (SSH connect, maybe 2~5 s)        DirectoryBrowser mounts
                                  │                                 useEffect → systemService.info()
                                  │                                 ChannelClient still Uninitialized
                                  │                                 requests auto-queue waiting for Initialize (no timeout)
                                  │
                                  services.exposeOnChannelServer()
                                  registerChannel("system", ...)
                                  server.ready() ─── sends Initialize → Initialize received
                                                                     ChannelClient: Uninitialized → Idle
                                                                     queued requests sent immediately ─ ─ ─ ─ ─ → system channel already registered, handled directly
                                                                  ← ─ result returned ──────────────────→
```

## Fix

Add a `deferInit` option to `ChannelServer`:

- **Local mode**: send `Initialize` immediately at construction (behavior unchanged)
- **Remote mode**: do not send `Initialize` at construction; call `server.ready()` to send it manually after all `registerChannel` calls complete

Files involved:
- `packages/rpc/src/channels.ts` — add the `deferInit` param to the `ChannelServer` constructor, add the `ready()` method
- `packages/rpc/src/logging-middleware.ts` — `LoggingChannelServer` passes `ready()` through
- `packages/desktop/src/host/index.ts` — remote mode passes `deferInit=true` and calls `server.ready()` after service registration

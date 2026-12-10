# WSL remote workspace proxy auto-resolution

## Background

The desktop app's network proxy config belongs to the Windows Host; the Agent in a WSL remote workspace is a separate Linux process.
In WSL NAT network mode, the Agent cannot treat `localhost:port` as the Windows Host's proxy address, causing
model, MCP, or tool network requests to fail after the workspace connects. Current staging already routes remote resource downloads through the Host proxy;
this design only fills in the runtime proxy boundary of the Agent inside WSL.

## Goals

- Reuse the settings page's existing explicit `httpProxy` / `httpProxyNoProxy` config.
- In WSL NAT mode, automatically convert loopback proxy addresses into the WSL-reachable host gateway address.
- Keep the original value in WSL mirrored mode or when the proxy is already a non-loopback address.
- When auto-conversion fails, do not scan the LAN or guess ports, and keep the original config as a diagnosable fallback.
- SSH, Docker, server remote, desktop `desktop-continuous`, and mobile `web-remote-replayable` chains keep their original behavior.

## Non-goals

- No global proxy discovery or LAN port scanning.
- Do not transmit Windows credentials, shell environment proxies, or full proxy URL logs to the remote.
- Do not change the remote workspace owner, lease, queue, snapshot, or delivery semantics.
- Windows certificate path to WSL path conversion is not handled this round; custom CAs still need a separate follow-up design.

## Chain and boundaries

```text
AppSettings.httpProxy (Windows Host)
              |
              v
      WSL remote connect
              |
              +-- Host/CDN fetch: uses the Windows original proxy localhost:port
              |
              +-- WSL Agent env:
                    loopback + NAT -> resolve the WSL host gateway -> gateway:port
                    loopback + mirrored -> keep localhost:port
                    non-loopback -> keep the user config
```

Connection initialization only passes the proxy as an explicit remote runtime network option to the WSL server command;
it does not extend `pickRemoteRuntimeEnv(process.env)`, avoiding inheriting the user shell's `HTTP_PROXY` past the existing
runtime environment cleaning boundary. The remote server then applies this explicit network config to the next Agent spawn.

## Resolution rules

1. No explicit proxy: inject no proxy environment variables.
2. Proxy host is not `localhost`, `127.0.0.1`, or `::1`: keep the original proxy URL.
3. Proxy host is loopback:
   - First probe the original loopback TCP port inside WSL; on success treat it as mirrored/directly reachable and keep the original value;
   - When the original address is unreachable, prefer the next hop of `ip route show default` as the host gateway; only when `ip`
     is unavailable or there is no default route, fall back to `/etc/resolv.conf`;
   - route candidates rejecting loopback; resolv.conf candidates must additionally be private or link-local addresses, avoiding treating public/enterprise
     DNS as the host gateway; after finding a valid gateway, replace the URL hostname, keeping the scheme, port, auth, and path.
4. Gateway resolution or probing failure: keep the original proxy value and note in the connection log that auto-resolution was unconfirmed; do not block the WSL
   server handshake, so a wrong network diagnosis cannot block local workspace opening.

The auto-resolved address only lives in this remote server process and its Agent child process environment, never written back to the settings file,
because the WSL gateway address may change across distro restarts.

## Security and compatibility

- Only probe the host/port the user already configured; no network scanning.
- Logs record only the proxy resolution result's scheme, host, port, and resolution kind, hiding username, password, and path.
- Only `target.kind === "wsl"` uses this capability; SSH/Docker/server keep the original runtime environment.
- The remote Agent still belongs to shared-host attachment; the desktop chain keeps `desktop-continuous`, and the mobile chain keeps
  `web-remote-replayable`.

## Test plan

- Pure functions: replacement and redaction of loopback, IPv4, IPv6, non-loopback, and auth-carrying URLs.
- WSL backend: keep the original when loopback is reachable; replace when unreachable and the gateway resolves; keep the original when resolution fails.
- connect: only WSL injects the explicit proxy environment; `HTTP_PROXY` is not passed through from the calling process environment whitelist to SSH/Docker.
- Regression: existing remote asset, remote connect, WSL lifecycle unit tests; run `pnpm typecheck`, `pnpm lint`.

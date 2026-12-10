# Spark stdio Tap Proxy

In development, the Help menu can open `Capture Agent stdio Traffic`, routing the stdio NDJSON between the app and the Spark Agent through a sideband proxy.

## Behavior

- The menu item shows and takes effect only in local dev runtimes; test/release installers do not show it.
- The toggle state is written to `~/.spark/v2/dev/forge-stdio-tap.json`.
- Capture files are written to `~/.spark/v2/dev/stdio-traffic/<workspaceHash>/`.
- `latest.txt` points at the most recent `.ndjson` file the proxy generated.
- Running agents are not restarted; the toggle only affects agent processes started afterwards.

## Viewing

The `stdio 抓包` ("stdio capture") page of `apps/dev-docs` reads through a local Vite API
the most recently updated `.ndjson` file under `~/.spark/v2/dev/stdio-traffic`, displayed newest record first.
When the status shows `real tail`, the data comes from a real tap file; `mock replay` is for manual demos only and does not represent real agent traffic.

```sh
cat ~/.spark/v2/dev/stdio-traffic/<workspaceHash>/latest.txt
```

After getting the file path from `latest.txt`:

```sh
tail -f <traffic-file>.ndjson
jq 'select(.direction == "app-to-agent") | .message' < <traffic-file>.ndjson
jq 'select(.id == 7)' < <traffic-file>.ndjson
```

Each record keeps `direction`, `raw`, `message`, `parseError`, `id`, `method`, `sessionId` and `inputId`. `raw` is the original stdio line; `message` is the structured copy of parseable JSON.

The parameters of the credential cipher request `interaction/requestCredentialCipher`, and the matching reverse reply,
are hidden in both `raw` and `message`, keeping only communication metadata. The raw bytes forwarded to the peer are unchanged;
dev capture must never write credential plaintext to disk.

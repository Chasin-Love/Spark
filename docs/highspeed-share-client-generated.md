# Highspeed Client-Generated Share Card

## Constraints

- After the speedup card expires, the client publishes the bottom-left share card directly from the persisted token/TPS stats, no longer calling the server-side `share` API.
- The in-conversation and bottom-left entries open the same share dialog; the dialog keeps the Copy image action.
- Copy image generates only the stats area as an SVG image, without the dialog's bottom copy or buttons.
- The share URL, share id and corresponding mock are removed from the Highspeed share flow.

## 20/80 Time Estimation Convention

- Regular model total time is composed of 20% tool time and 80% model inference time.
- Highspeed only shortens the model inference part; tool time stays the same; the model inference speedup ratio uses the card-level `highspeedTps / regularTps`.
- For each message, back-compute the regular model time from the actual Highspeed execution time `H`: `N = H / (0.2 + 0.8 / modelSpeedup)`.
- Time saved is `max(N - H, 0)`; multiple serial messages on the same card are computed separately then summed, avoiding the skew of back-computing total time directly from card-level TPS.

## CLI Persisted Real Durations

- At turn end, the CLI aggregates `modelDurationMs` and `toolDurationMs` from model request and tool lifecycle events, and writes both plus the unclassified `otherDurationMs` into the user transcript's `highspeed` metadata; these fields are optional and compatible with old messages.
- Share stats prefer this persisted real split: tool time stays the same, model time is restored to regular model time by the `highspeedTps / regularTps` ratio; regular total time = tool time + other time + regular model time.
- If an old message lacks the real split fields, keep using the 20/80 estimate above, so historical cards do not break from the schema upgrade.
- Parallel tool execution is computed as the union of time intervals, avoiding double-counting parallel tools; model retry requests accumulate by each request's actual duration.

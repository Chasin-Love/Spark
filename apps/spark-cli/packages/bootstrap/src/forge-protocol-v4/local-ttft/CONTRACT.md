# local-ttft-cli

Only observes the CommandInbox, execution and model events, reusing the existing fact protocol. Timing does not change the acceptance, queue and retry rulings. Capacity, dedup and expiry follow the original contract; non-local input creates no new observation.

For the full timing, fields and verification criteria see `docs/monitoring/ttft-stage-telemetry.md`.

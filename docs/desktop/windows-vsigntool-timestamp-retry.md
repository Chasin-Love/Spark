# Windows vsigntool Timestamp Retry

## Background

The Windows packaging stage signs electron-builder artifacts by calling VSigntool/SafeNet through `scripts/sign-windows.ps1`. CI signs many executables in a row, and each signing requests the timestamp service; when a TSA like TrustAsia occasionally returns a `0x80072ee2` network timeout, one failure interrupts the whole packaging run.

## Rules

- `scripts/sign-windows.ps1` keeps the same command shape as the GUI logs: `vsigntool --config <config> --cmd sign -i <file> -m <mode> -r <rule>`.
- An explicitly set `VSIGNTOOL_PATH` takes priority over `PATH` auto-discovery, pinning the signing program CI actually invokes.
- Each signing rule retries at most 5 times by default, i.e. at most 6 attempts per rule; overridable via `VSIGNTOOL_RETRY_COUNT` or `-RetryCount`, where `0` means one attempt per rule. Windows CI uses the more conservative 2 retries, i.e. at most 3 attempts per rule.
- Retries wait 15 seconds by default, overridable via `VSIGNTOOL_RETRY_DELAY_SECONDS` or `-RetryDelaySeconds`, where `0` means retry immediately after failure.
- A single `vsigntool` run times out at 600 seconds by default, overridable via `VSIGNTOOL_ATTEMPT_TIMEOUT_SECONDS` or `-AttemptTimeoutSeconds`; the valid range is 1-3600 seconds. Windows CI sets 120 seconds.
- Retrying is the first-layer policy: after the current rule fails, the standard retry count must be exhausted with the same rule first; a single error never switches rules immediately.
- Timestamp provider switching is the second-layer policy: only when the current rule's retries are exhausted and the last child process's raw output still matches a clear timestamp/TSA/`0x80072ee2` signature does it switch to the next VSigntool rule; the new rule gets a full retry count again. The attempt-timeout diagnostics injected by the script itself do not join this judgment, avoiding PIN, SafeNet or local tool hangs being misjudged as TSA failures.
- SafeNet/smart-card errors (for example `0x8010006a`) get no special classification; the standard retries run under the current rule, and after exhaustion it fails directly, never switching timestamp rules over a SafeNet error.
- The default fallback rule is `forgedigicert`, requiring the CI machine's VSigntool GUI to have a same-named rule saved, and that rule must use the DigiCert timestamp.
- The rule name list is overridable via `VSIGNTOOL_TIMESTAMP_FALLBACK_RULES` or `-TimestampFallbackRules`, for example `forgedigicert,forgeglobalsign`.
- The rule list is deduplicated case-insensitively. The script validates the main rule exists at startup; a fallback only checks `config.xml` when about to switch, and if missing it errors clearly and stops, never spending another round of retries on a nonexistent rule.
- The current VSigntool sign command only exposes `-i/-m/-r`, with no separate TSA parameter; the script changes the timestamp provider by switching `-r <rule>`, without modifying `config.xml`.
- The script reads `stdout` and `stderr` concurrently, avoiding error output filling the pipe and hanging CI.
- After a single signing times out, the script checks the `taskkill /T /F` exit code and confirms within a bounded time that the target process really exited; only when that path succeeds may it report the process tree terminated and allow the next retry. If `taskkill` fails, `Process.Kill()` is only a parent-side cleanup measure: it must report process-tree termination failure plus "child process unverified", and immediately end the whole signing script, forbidding in-rule retries or a fallback starting a new signer. Termination waiting and output collection must both be bounded.

## Runtime budget and verification

The theoretical signing budget for one artifact is roughly:

```text
rule count x (attempts per rule x per-attempt timeout + in-rule waits) + rule-switch waits
```

CI defaults to at most 2 rules, 3 attempts per rule and a 120-second per-attempt timeout; if every run hits the deadline, the theoretical cap for one artifact is about 13 minutes. Real packaging signs many artifacts, so the job still needs an overall timeout guard.

After signing, Windows native verification still confirms the timestamp exists:

```powershell
signtool verify /pa /tw "path\to\artifact.exe"
```

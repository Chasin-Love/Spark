# Intermittent production API failures in SSH artifact sharing

Status: needs-triage

## Confirmed runtime facts

Business baseline `54ece08f23f79ae54aea1f51e0d941497d627392`, same-source production build, using a verified working real account.
Desktop generated `report.html` on the Source over a formal SSH connection; the file contains the test marker; publishing was confirmed through the product UI.

- `r3-server-20260924090435267-55e0c4` published successfully; public preview and downloaded file both passed assertions.
- `r3-server-20260924091406992-dde620` and `r3-server-20260924091613035-7dbace` failed independently; the artifacts uploaded but stopped at the checking stage.
- `r3-server-20260924093538609-e2bdb1` succeeded again, ruling out a permanently unusable account or missing remote files.
- `r3-server-20260924094553403-374a70` failed again. Read-only observation of Node HTTP diagnostic events on the case-dedicated Source Core recorded that production
  `POST /api/v1/shares/preparations/<id>/confirm` returned **HTTP 503** with a JSON response type.
  Request ID: `20260924094737fb81e1d45bbdf211785c`; response observed at `2026-09-24 09:48:07.717 UTC`.

HTTP evidence is in the [safe-field record](../../../packages/desktop/.e2e-artifacts/remote-stability-20260924/share-http-observation2.jsonl);
the stages of the two independent failures are in [first](../../../packages/desktop/.e2e-artifacts/remote-stability-20260924/share-final-1.json) and
[second](../../../packages/desktop/.e2e-artifacts/remote-stability-20260924/share-final-2.json).
The observation did not modify requests or responses and saved no auth headers or bodies; the observation process was reclaimed with the case container.

## Boundary and remaining investigation

This failure is confirmed to have a real server-side 503; it cannot be attributed to a WDIO wait timeout, nor hidden by automatic retries.
The backend root cause of the 503 is undetermined; the share service or upstream logs need checking by request ID.
The first two checking failures and an earlier uploading failure collected no HTTP status, so they cannot all be asserted to share one cause.
The UI only shows the failed stage and "the server returned no locatable details", with no usable request ID; error diagnosability still needs investigation.

The test now waits for both success and explicit failure end states; failures immediately record the stage, text and elapsed time; success still requires downloaded byte reconciliation.
The two checking failures each reached an end state in about 12.5 seconds, avoiding the old logic's unconditional 120-second wait. No business or server code was modified.

Reproduction entry: in the standalone production build deploy directory, with `R3_BUILD_ENV=production R3_LIVE_HOME=<account-material HOME>`,
run `node harness/remote/run-queue.mjs share`. Keep each independent result; do not only aggregate the successful rounds.

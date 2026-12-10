# provider-provisioning-status

The local Host service for the data-sync page's "model providers" category ("model providers (read-only)" in \`docs/remote/data-sync.md\`, R3 §8.3.6): reads / retries the Main coordinator's Provisioning lane by sourceServerId.

- \`IProviderProvisioningStatusService\` (channel \`provider-provisioning-status\`): \`getStatus({ sourceServerId, waitForIdle? })\`, \`retry({ sourceServerId })\`, both returning \`ProviderProvisioningLaneStatus\` (\`{ lane: "none" }\` or \`{ lane: "present", running, lastResult? }\`).
- \`createHostProviderProvisioningStatus(postMessage)\` (\`node.ts\`): the Host-side implementation, requesting Main via \`provider-provisioning-lane-request\` and receiving \`provider-provisioning-lane-result\` by requestId; the Host message loop hands results to \`handleResult\`.

Invariants:

- The only data source of results is the Main coordinator's lane; this service does not cache or persist.
- Registered only on the desktop local Host; not in the remote workspace RPC contract, the source-settings service set, or the phone allowlist.
- No timeout: Main answers every request (replying "no lane" when there is no coordinator).

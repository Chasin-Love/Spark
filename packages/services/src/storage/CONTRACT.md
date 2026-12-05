# storage module contract

The server side of the settings page "Data & stats -> Storage management": scans the local \`.spark\` data root, aggregates by category, and cleans by category. Spec: \`docs/settings-storage-management.md\`.

Invariants that types and tests cannot express:

- At most one running job at a time; \`startScan\` implicitly cancels the old job, and \`cancelScan(jobId)\` is a no-op for a non-current job.
- Within one job a progress snapshot's \`bytes\` only grows; \`status\` can only go from \`scanning\` to \`complete | cancelled | failed\`.
- \`clean\` deletes only paths explicitly matched by the catalog and passing \`cleanPlan\` validation; the protected allowlist is never deleted under any category; failures are recorded per path in \`failures\` without throwing a whole-operation exception.
- \`entries\` aggregate only to one level below rule-hit paths, with a count cap; snapshot size is independent of total file count.
- The data root comes from the injected \`RootsResolverPort\` (desktop passes \`homedir()\` and \`getDataBaseDir()\`); the module reads no environment variables or settings files.
- Desktop only; it does not enter the task realtime chain and does not distinguish \`desktop-continuous\` / \`web-remote-replayable\`.

- \`preinstalled-tools\` belongs to its own \`preinstalledTools\` category with cleanability none; its deletion belongs solely to the preinstalled-tools process.

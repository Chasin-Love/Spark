# Web Remote v3 Static Asset Parallel Deployment Design

> Archived: the deployment section is superseded by the [Relay V2 consolidation task](../../issues/web-remote-control-relay-v2/07-contract-v1-removal-and-docs.md). Old steps and migrated infrastructure references have been removed; this cannot serve as the current release runbook.

The historical design goal was to isolate mobile static assets by path, preventing new assets from overwriting old App versions. Current V2 implements this isolation with OSS version directories; see [Remote v4 static deployment](../../web-remote-control/remote-v4-static-deployment.md).

The `/remote/__test__` independent test chain is kept; build, image push and route verification follow the current static deployment doc. Final behavior of app-layer relay pairing, workspace bridge and task restore is in [Relay V2](../../web-remote-control/relay-v2-pairing.md).

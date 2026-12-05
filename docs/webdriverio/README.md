# WebdriverIO Docs Mirror Note

`docs/` is a trimmed mirror of the upstream WebdriverIO 9.x docs, matching the project's current 9.27.0 major version, but not a complete offline site: build-generated command/API pages and other package docs are not copied, so `/docs/...` routes may only open on the upstream website.

The project still uses the upstream-deprecated `wdio-electron-service`; install examples in the docs only reflect the mirror's origin, and upgrades should evaluate migrating to `@wdio/electron-service`. Actual test configuration follows `packages/desktop` dependencies and config.

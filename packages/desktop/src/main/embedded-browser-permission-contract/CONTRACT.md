# Built-in browser permission contract

The existing \`applyEmbeddedBrowserPermissionPolicy\` is the assembly entry for an Electron partition. Initialization waits for site permission records to load, then registers request/check/device handlers; each partition is assembled only once.

The site permission manager holds persistent grants; the current policy instance holds session grants and pending requests. request and check both query by standard URL origin; paths and trailing slashes do not change the site, while a different protocol or host is isolated. Unauthorized sensitive permissions go to the injected prompt; unknown permissions are denied.

```text
Electron request/check -> standard origin -> the same grant record -> allow / deny / user decision
```

Device options and persistence go through the existing desktop module. This module does not change permission cleanup, main-window routing, or cross-process protocols. The current E2E entry is \`packages/desktop/test/e2e/browser/permissions/browser-permission-prompt.test.ts\`. The original App unit tests are retired; their standalone policy boundary assertions no longer count toward coverage.

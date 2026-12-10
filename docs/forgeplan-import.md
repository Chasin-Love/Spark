# Spark Plan Source Attachment Notes

## Source

- Source repo: internal repo `forge/forge-server`
- Source branch: `main`
- Source commit: `b29f7bf78388d137bdf078bb644963bee611c80c`
- Source directory: `internal/application/forgeplan`
- Landing spot in this project: `code/forgeplan`

## Boundary

`code/forgeplan` keeps the original `forge-server` Go package and internal import paths, for later comparison, migration or implementing off-peak task / plan capabilities.

The current change only attaches the source directory to this project; it does not wire this Go code into the repo's build, runtime or UI flow.

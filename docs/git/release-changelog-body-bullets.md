# Release changelog body bullets

Updated: 2026-05-08

`npm run release` uses `release-it` to generate the version changelog. The release config moved to `.release-it.mjs` because `@release-it/conventional-changelog`'s `writerOpts.transform` and templates need JavaScript functions that JSON config cannot express.

Generation rules:

- Commit headers keep grouping by Conventional Commits, e.g. `feat` goes to `Features`, `fix` goes to `Bug Fixes`
- Standalone bullets in the commit body shaped like `- xxx`, `* xxx` or `+ xxx` are appended under that commit's entry
- Non-bullet paragraphs do not enter the changelog
- `BREAKING CHANGE` / `BREAKING-CHANGE` still go through the conventional changelog notes mechanism, not emitted as ordinary body bullets

Example:

```text
fix(web-remote): harden mobile reconnect flow

- add safe home-only services
- extend workspace reconnect timeout
```

Generates:

```md
* **web-remote:** harden mobile reconnect flow ([38dd68b](...))
  * add safe home-only services
  * extend workspace reconnect timeout
```

Related implementation: `scripts/release-it/changelog-writer.mjs`.

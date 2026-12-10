# Separating Release Build from Publish Metadata

## Purpose

The installer, signing, notarization, blockmap and the Electron Builder generated `latest.yml` are all done in the build stage. Release notes are edited by infra through the API directly into the update manifest in the shared directory; the z-code CI human confirmation only decides whether to continue uploading/publishing, no longer reading the repo changelog or rewriting the update manifest.

## Current CI sequence

```text
pnpm release (default release-it)
   version + CHANGELOG.md + release commit/tag/push
   |
   v
commit/tag
   |
   +--> build:macos/windows/linux
   |      installer + blockmap + basic latest.yml
   |      the candidate artifacts in the shared directory stay without releaseNotes injected
   |
   v
   release:approve  <--- manually approved after infra finishes editing the notes
          |
          v
   release:validate
      validate the six platforms' update YAML, notes, installer digests and remote components
          |
          v
   release:upload:* (RELEASE_ARTIFACT_MODE=publish)
          |
          v
   CDN preload -> gray publish -> stable publish
```

Before `release:approve`, neither the official OSS upload nor the release API is called. The installers stay in the CI runner shared directory; after approval, validate runs first, and only after it passes do the upload jobs read them.

## Pre-release version boundary

Version tags with a pre-release suffix (like `v3.16.3-preview.1`, `-alpha.1`, `-beta.1`, `-rc.1`, and other `x.y.z-<identifier>`) keep only the build and artifact notification jobs, never creating the official `release:approve`, `release:validate`, six-platform upload, CDN prewarm, canary, full rollout or release notification jobs. The rule matches by the `x.y.z-` prefix, allows a lowercase `v` prefix, and does not validate whether the suffix is legal SemVer; so an illegal SemVer tag like `v3.16.3-rc.01` is also excluded. Build metadata in `x.y.z+build.7` does not count as a pre-release suffix.

The production remote frontend's version directory and latest upload jobs are likewise not created in a pre-release tag pipeline, avoiding references to the excluded `release:validate`; the test remote frontend upload keeps its existing rules. Plain official tags, Preview identity, test tags, sandbox and `ci*` branches keep their own existing boundaries.

The regression evaluates the first-match rule on real YAML, covering the suffixes above, custom and numeric suffixes, illegal SemVer, build metadata, official versions and the existing isolation scenarios. Desktop release and remote production upload declare their own independent expectations; the production auto-upload rule only accepts official versions and build metadata, keeping no pre-release branch shadowed by the earlier exclusion rules. The exclusion rules are not verified through actual uploads or publishes.

## release-it boundary

`pnpm release` only runs the default release capabilities in `.release-it.mjs` plus `@release-it/conventional-changelog`: bump the version, maintain the root `CHANGELOG.md`, create the release commit/tag and push. The repo no longer mounts the AI rewrite, Feishu review or `changelogs/vX.Y.Z*.md` local-generation plugins for release-it, and the CI release chain no longer consumes the root `CHANGELOG.md`.

Note editing is owned by infra and lands directly in the `latest.yml` in the runner shared directory. After all builds finish and infra completes the note editing, the release owner lets it through the `release:approve` human gate; then `release:validate` automatically and uniformly checks the six platforms' versions, non-empty notes, update YAML references, file sizes and digests, and requires the remote manifest to contain exactly the four platforms `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64` with each internal `platformArch` matching its filename. Only after the integrity check passes do the per-platform upload jobs read the latest content from the shared directory and upload.

Before collecting the current version, `build:remote:assets` only cleans the old `manifest-*.json` and `components/` in the shared release root directory, never touching the `macos-*`, `windows-*`, `linux-*` directories written by parallel platform builds. This way a same-version retry never mixes the previous remote manifest or components into the current candidate set.

## Key files

- `scripts/ci-collect-artifacts.mjs`: only collects and fixes the base artifacts, never injecting release notes.
- `scripts/validate-release-artifacts.mjs`: validates the integrity of the six platforms and remote assets after approval, before upload.
- `scripts/upload-oss.sh`: official upload uses `RELEASE_ARTIFACT_MODE=publish`, reading the infra-edited manifest from the shared directory; a missing top-level `releaseNotes: |-` fails closed.
- `.gitlab/ci/50-release.yml`: `release:approve` confirms the infra notes are ready, then `release:validate` provides the unified integrity gate that the per-platform upload jobs depend on.

## Failures and retries

- Infra has not yet written notes into the shared directory's `latest.yml`: do not click approve; an early approval gets rejected at the validate stage.
- Any mismatch in version, referenced files, size, sha512, the remote manifest four-platform set or a remote component: the validate stage rejects the release.
- A single platform upload fails: no rebuild needed; retry the corresponding upload job from the same shared candidate directory.

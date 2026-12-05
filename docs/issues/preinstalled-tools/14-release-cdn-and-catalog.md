# 14 — Official release: CDN deployment and built-in catalog

Status: in-progress

## Parent

[Preinstalled tools](../../preinstalled-tools/README.md)

## What to build

The resource publisher deploys the verified resources to the CDN, and the built-in catalog fills in relative paths. On 2026-11-06 the user confirmed wiring in the 15 already-uploaded resources, defaulting to only `https://cdn-zcode.z.ai/zcode/preinstalled-tools`; the environment variable override still keeps an ordered candidate list. Once done, users can download the preinstalled tools for their platform.

This ticket takes over the real-CDN part of the old ticket [Document tool preinstall 11](../document-tool-preinstall/11-real-resources-and-local-full-chain.md). The first step is done by the publisher (manual); after deployment completes, the Agent writes the catalog and verifies.

- Content handed to the publisher:
  - each resource's archive and resource description;
  - `LICENSES/` and `SOURCES.json`;
  - source packages of GPL components, for archiving.
- The publisher uploads the archives to `archive.path` under each base URL, then uses the publish command to generate catalog entries carrying `archive.path` and writes them into the built-in catalog. See the spec's "download address" for the base URL and path rules.
- Write conditions:
  - The macOS arm64 entries can be written once 12 passes.
  - Entries for other platforms wait until the corresponding platform passes in 13.
  - Resources that have not passed legal review ([01](01-license-review.md)) are not written.

## Acceptance criteria

- [ ] An official build can download and install the five macOS arm64 resources from the real CDN.
- [ ] Only `cdn-zcode.z.ai` is requested by default; when multiple base URLs are explicitly configured, the next candidate is tried in configured order after a failure (PT-10).
- [x] Each catalog entry's size and SHA-256 match the delivered resources.
- [ ] GPL component source packages are archived on the CDN, and the addresses in `SOURCES.json` are reachable.
- [ ] All materials required by 01's conclusion are in place.

## Blocked by

- [01 — Legal confirmation: distribution obligations of preinstalled resources](01-license-review.md)
- [12 — Local macOS arm64 real-resource full-chain acceptance](12-macos-arm64-full-chain.md)
- Entries for each platform additionally need the corresponding platform to pass in [13](13-other-platform-verification.md)

## This integration

- For resource scope and versions see the [built-in resource list](../../preinstalled-tools/README.md#built-in-resource-manifest-2026-11-06). This round uses only the already-uploaded bytes, with no repacking and no rewriting of resource identity.
- Upload verification is done: 30 files, 1835783848 bytes, with all objects' size, CRC64 and CDN access passing; the archive SHA-256 matches the resource descriptions.
- Legal review and other platforms' native acceptance are still tracked per the linked tickets, and are not auto-marked done because of the CDN upload or this code integration.

- 2026-11-06 technical integration verification: a macOS 26.5.2 arm64 dev build using the built-in catalog with no CDN override passed real download/install of the five tools and 7 public entry checks; batched with the empty-catalog regression at 2/2 PASS, recorded as `desktop-e2e-20261106070932810-p22478-6662e2670f4e28ce`. This round did not trigger the retry branch; it does not replace the official release build, other platforms' native acceptance, or the legal conclusion.

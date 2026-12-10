# Spark Release Notification Card

## Goal

After a formal release ships, `release:notify:feishu` uses Zara to send a Card 2.0 changelog to the configured Feishu groups. The card content comes from the infra-edited shared-directory `macos-arm64/latest.yml.releaseNotes`, keeping a clear, restrained information hierarchy on both mobile and desktop.

## Information structure

- Header: version number, formal release status and notification icon, using a blue theme.
- Summary block: shows only "this update has been released" plus the counts of new features/bug fixes, never CI, the releaser or internal addresses.
- Changelog: only non-empty sections show; "new features" expands first, a fix-only release expands "bug fixes" directly, and unknown headings go under "other updates" with their full entries kept.
- Links: the bottom keeps only the official-site and docs jump buttons, producing no server-side callbacks.

## Visuals and compatibility

- Uses Card 2.0 `schema: "2.0"` and `default` width.
- Main colors are limited to blue, white and gray; no gradients, big images, celebration emoji or high-saturation decoration.
- Long-text density is controlled through container padding, light backgrounds and collapsed sections, not stacked big headings.
- The Feishu conversation preview must include the version number; the card is forwardable, and old-client incompatibility degrades through Feishu's own display.

## Sending boundaries

- Test tags, sandbox releases and `SPARK_ENV=test` send no formal notification.
- Only after a stable release succeeds does a manual `release:notify:feishu` run send.
- The tag pipeline automatically uses `CI_COMMIT_TAG` as the version; a non-tag rehearsal with `CI_RELEASE_BRANCH=1` must explicitly provide `ZARA_RELEASE_NOTIFY_VERSION`, or the notify Job fails before calling Zara.
- The default recipients cover 5 confirmed Spark user, internal and platform beta groups; maintained uniformly through the comma-separated `ZARA_RELEASE_NOTIFY_RECEIVE_ID`, with CI regression assertions updated in sync when a group is added.
- The formal notification reads `releaseNotes` from `${SPARK_CI_SHARED_ROOT}/${TARGET_OUTPUT_DIR}/macos-arm64/latest.yml`; a missing manifest, a version mismatch with the notify version or empty notes fail directly, with no fallback to the repo `CHANGELOG.md`.
- Each recipient is sent independently with a stable Feishu `uuid` derived from "version + recipient"; one group's failure does not block the rest, and the final error lists the failures. Past Feishu's one-hour dedup window, failed groups can only be resent precisely via `ZARA_RELEASE_NOTIFY_RETRY_RECEIVE_ID`.
- Before sending, Markdown link targets and bare intranet URLs are removed, and cards over the 24 KiB safety budget are refused, reserving serialization headroom for Feishu's 30 KiB request limit.
- A dry run only outputs the card JSON, never calling the Feishu API.
- Zara/Feishu failure logs keep only the status code, error code and a redacted summary of at most 500 characters, never the full third-party response.

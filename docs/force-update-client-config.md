# Force Update Client Config

## Background

Spark Desktop needs to support remote version gating. When the remote config explicitly issues a force-upgrade requirement, Desktop clients below the minimum version must be blocked from use before the main window is created and guided to update; when the remote does not issue that config, no local version comparison happens and the existing startup flow is unchanged.

## Config fields

The remote `GET {activeForgeEndpointOrigin}/api/v1/client/configs` `data.configs` may add:

```json
{
  "forceUpdate": {
    "minimalVersion": "4.0.0"
  }
}
```

The Desktop main pre-startup guard reads the active Spark endpoint resolved from the current `SPARK_ENV` / endpoint override: `pnpm dev:desktop` defaults to the same as `dev:desktop:prod`, so it requests the production server; test environments must explicitly run `pnpm dev:desktop:test`. The same-named field shape in the static `https://cdn.forge-ai.com/forge/config/default.json` is only kept for parse compatibility and is no longer the fixed read address of the Desktop pre-startup guard. Client config parsing in business services keeps reusing the same field semantics.

## Decision rules

- Comparison only happens when `forceUpdate.minimalVersion` is a non-empty string.
- No forced upgrade triggers when `forceUpdate` is not issued, or `minimalVersion` is missing, empty or not valid semver.
- The local version uses the compile-time `SPARK_VERSION`.
- Compare the local version with `minimalVersion` using semver semantics; a local version below the minimum is judged to need a forced upgrade.
- Prerelease versions follow semver rules: for example `4.0.0-beta.1` is less than `4.0.0`.
- When both remote and local config reads fail, no gate is applied, reserving the interface to skip update checks and enter the UI in a fully offline state; if an explicit offline policy is needed later, it should be wired into the Desktop main guard, not sunk into the UI Root.

## Product behavior

- When Desktop needs a forced upgrade, the main process shows a standalone small window/system dialog before creating the main window, without opening the main UI or entering the workspace or settings page.
- The prompt content only states the current version and the minimum usable version, avoiding repeated description.
- Desktop offers two upgrade paths:
  - Auto upgrade: trigger the existing auto update check/download flow; if the update is already downloaded, go straight to restart-and-install.
  - Manual upgrade: open the official download page, routed to the Chinese or English page by app language.
- After the user closes or handles the forced upgrade prompt, the old client does not continue into the main UI.
- Web / phone remote control is not part of this force-update change; the phone side keeps its existing "usable only after a project is opened" semantics, with no new force-update fallback page or manual upgrade entry.

## Multi-end boundary

This capability only reads the current active Spark endpoint's `client/configs` before the Desktop main creates the main window and blocks startup; it does not modify session, task stream, snapshot, queue, owner command or the replayable/continuous message chain. Phone Web remote control still enters the existing Root through a shared-host attachment, and this Desktop force-update logic neither spreads replayable restore semantics into the desktop continuous main chain nor changes the phone remote-control boundary.

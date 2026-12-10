# Todo137: hide the GLM-5.3 vision badge on the Start plan

> Status: implemented, acceptance results below. 2026-09-12.

## Background and ruling

[Todo126 section 4](todo-126-glm-flash-pdf-and-coding-plan-turbo-defaults.md) only covers personal, team Coding Plan and manual plan Keys. The current shared check missed the Start plan `start-plan`, and an old unit test explicitly required it to show the vision badge. The user confirmed the Start plan should also hide the GLM-5.3 vision badge, following the existing display exception.

## Rules after the change

- Not shown when `supportsImage !== true`.
- Hidden when the model ID case-insensitively equals `glm-5.3` exactly, and Access is a manual Coding Plan Key, or the account is on a personal / team / Start plan.
- Applies to both Z.ai and BigModel Start plans. Flash, other models, plain API Keys and off-peak plans keep current behavior.
- Only changes the display condition of `shouldShowModelVisionBadge`. The settings page and the model picker share the check, consistent across desktop and mobile Web; image upload, actual image capability, model requests, config files, Schema and builtin revision are all unchanged.

## Implementation and acceptance

- [x] First extend the settings page and menu unit tests, covering both vendors' Start, keeping Flash and real supportsImage; confirm the old implementation fails.
- [x] Add `start-plan` to the shared check, with a comment explaining the earlier omission; no new state, interface or extra check chain.
- [x] Extend the existing browser cases to visit both vendors' Start, verifying the settings list and the opened model menu; covering 390 Chinese light and 1200 English dark, keeping existing plan regression. The cases stay pending and do not masquerade as native or phone Host joint testing.
- [x] Run the related unit tests, browser cases, typecheck, lint and architecture checks, record the results, then commit.

## Implementation record (2026-09-12)

- Production only changed the shared UI pure function: added `start-plan`, renamed a variable to avoid calling the Start plan a Coding Plan; the existing call chains of the settings row and model menu are unchanged.
- Red first: 3 failures across two unit test files (both vendors' Start menus, the settings row), and both browser cases failed because Start's GLM-5.3 still showed the vision badge. After the fix, 77 unit tests and 2 browser cases pass; each browser case walks both vendors' Start, personal, team and manual plan Keys.
- Browser coverage at 390 Chinese light and 1200 English dark, actually opening the model menu and checking the settings row; GLM-5.3 hidden, Flash kept, screenshots at `/tmp/forge-provider-settings-batch/vision-start-*.png`. Used the existing isolated Chromium runtime to work around the missing local libatk, without changing system or product dependencies. This is shared-component browser acceptance, not a substitute for Windows/macOS native packages or real phone remote control.
- Root `pnpm typecheck` passed; `pnpm lint` had 0 errors and 42 warnings on unmodified files; architecture check 0 violations. The first standalone E2E typecheck hit an old dependency declaration; after the root type build completed, re-running `pnpm --filter @spark/desktop typecheck:e2e` passed.
- No changes to Provider/Model config, Schema, network, image capability or the upload chain, and no builtin revision change.

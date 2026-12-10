# Bugfix 06: Provider read-only field lock affordance

> Status: completed

## Problem

A Built-in Provider's Base URL and API format display per the Official Config, but the settings page used
nearly the same visual structure as ordinary inputs. Although the fields cannot be focused or edited, the user
cannot tell at a glance that they are read-only facts, easily reading "not clickable" as a broken control.

## Target behavior

- Base URL and API format keep showing the real Effective Provider Config;
- Read-only fields keep the ordinary input's background, border, font size and height, with no disabled opacity or extra card;
- Every read-only field fixedly shows a lock icon on the right, clearly saying the field is not editable;
- The lock icon provides a localized accessible name, never relying on the visual glyph alone to convey state;
- A long Base URL may keep wrapping, the text taking the remaining space without squeezing the lock icon;
- Editable Providers, API Key, model config, save and Overlay semantics are completely unchanged.

## Root cause and fix boundary

The root cause: `ProviderConnectionSection`'s read-only branch only replicated the input surface, offering no visual hint of the read-only state.
The fix adds a uniform read-only field component and lock icon in that display branch only, never touching Provider Config, Registry or permission checks.

## Acceptance

- An ordinary Built-in Provider's Base URL and API format each show one lock icon;
- The lock icon has an accessible name in both Chinese and English locales;
- Editable Providers keep the original Input/Select, with no lock icon;
- Desktop, Web, narrow and wide layouts and all themes stay usable;
- UI targeted tests, typecheck, lint, format check and `git diff --check` passed.

## Implementation result

- `ProviderConnectionSection`'s read-only branch uniformly uses a single-layer read-only field look, Base URL and the visible API format
  with `LockKeyholeIcon` fixed on the right;
- The text uses `min-w-0 + flex-1 + break-all` to take the remaining width, the lock icon keeps `shrink-0`, and a long URL
  never covers or squeezes out the state hint;
- Chinese and English provide the accessible names "{field}（只读）" and "{field} (read only)" respectively;
- The editable branch keeps the original `Input` and `ProviderApiFormatSelect`, with no change to save, Overlay or Registry;
- 36 Provider/Model UI targeted tests passed, root `pnpm typecheck` passed, root `pnpm lint` passed
  (0 errors, 34 pre-existing warnings), and the modified-file format check and `git diff --check` passed.

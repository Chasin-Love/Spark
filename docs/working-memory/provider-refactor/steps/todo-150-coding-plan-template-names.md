# Todo150: Drop "API" from Coding Plan Template Names

Status: implemented with targeted verification and code review done; not pushed, online config not published, pending real-device display acceptance.

## Scope and Constraints

- The add-provider top-row names change to `BigModel Coding Plan` and `Z.ai Coding Plan`, consistent in Chinese and English.
- The bottom-row plain API ones are `BigModel API` and `Z.ai API`.
- Only the Built-in `templateNameMap` is modified, reusing the page's existing read logic, with no frontend special-casing.
- Template IDs, Access, URLs, model configs and existing Personal Provider names are kept; no data migration.
- The production config revision is bumped to 28, and the test config is generated through the existing script; remote config is not auto-published.
- This item continues and supersedes the historical template naming of [Todo111](./todo-111-zhipu-coding-plan-api-key-and-standard-api-templates.md).

## Implementation and Acceptance (2026-09-14)

2026-09-15 addition: per the user-specified brand spelling, the two templates' `Z.AI` changed to `Z.ai`. Only the template Chinese/English names changed, with the test config generated; not expanded into a global replacement across account Providers, historical docs or users' personal names. Added production/test config assertions, and verified card and tooltip names in the existing dual-theme browser icon cases.

Additional verification: the name unit tests were red on 2 items first; after the change, 18 items across the Zhipu/OpenRouter files passed, and 4 browser cases passed covering the Pro dual-theme Z.ai icon with template names and the OpenRouter name. After tooltip checks, Escape is pressed explicitly and disappearance is awaited, so one tooltip does not affect the next card. typecheck, Desktop typecheck:e2e, config sync check and architecture check passed; lint 0 errors, 42 existing warnings. Browser pending does not substitute for full安装包／手机远控验收，未发布线上配置。

- [x] Implementation commit: `b43bcb2588`.
- [x] Name assertions were added first and confirmed failing; after the change, 15 template and config integrity tests passed.
- [x] Production/test config sync check, typecheck and format check passed; lint 0 errors, 42 existing warnings; architecture check 0 violations.
- [x] Review confirmed the config only changed names and revision; plain API and other behavior unchanged.
- [ ] After config publish, confirm on a real device that the two card names on the add-provider page are correct; desktop/mobile UI acceptance was not run this round.

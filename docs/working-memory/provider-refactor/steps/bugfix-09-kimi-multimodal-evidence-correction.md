# Bugfix 09: Kimi multimodal capability evidence correction

> Status: completed
>
> Date: 2026-09-01

## Problem

The Built-in Config got these models' capabilities wrong:

| Model            | Current value            | Current official facts                                    | Target value |
| ---------------- | ------------------------ | --------------------------------------------------------- | ------------ |
| `kimi-k3`        | Image=false, Video=false | the Kimi API and K3 launch material clearly state native vision, supporting image and video understanding | true / true  |
| `kimi-k2.7-code` | Image=false, Video=false | the Kimi official FAQ clearly supports Text, Image, Video | true / true  |
| `k3-256k`        | Image=true, Video=true   | the Kimi Code model table clearly says Image only         | true / false |

`packages/provider-node/test/zcode-builtin-integrity.test.ts` also asserted the first two wrong values, letting the wrong config pass tests reliably.

## Root cause

The 2026-08-28 Built-in material refresh recorded only K3's context length in the research summary, not its multimodal capabilities. At implementation time,
"not recorded in this material" was wrongly read as "the model does not support it", and the existing true values were lowered to `false`. This is not a Resolver, Overlay or
Adapter problem, but an incomplete manual projection rule from published evidence to Config.

## Fix

1. Fix the integrity test first, pinning the three official facts and proving the old Config fails.
2. Correct the corresponding Model Match Rules, adding no Provider/Model special-case code.
3. Increment the Built-in revision, ensuring a running Config Source observes the newly published facts.
4. Add a capability-downgrade gate to the Built-in maintenance design: absent material must not overturn an already published positive capability.
5. Record this revision and the current official sources in the release evidence report.

## Impact surface

```text
Built-in Model Match Rules
            |
            v
Effective Model Config
            |
            v
Provider Registry / Active Model.properties
        |                    |
        v                    v
Settings page and model selector   Runtime input checks / Adapter encoding
```

- No new capability DTO, no capability inference by Model ID in the Runtime.
- Already created Active Models stay frozen; Models created after the Config refresh use the new facts.
- Desktop continuous, Web Remote replayable, Session Selection and queue semantics are unchanged.
- Video stays bounded by both `input_format.support_video` and the Adapter's actual encoding capability.

## Verification

- Real Built-in Config parsing: the three media capabilities of K3, K2.7 Code and K3-256K.
- `@spark/provider-node` targeted unit tests and typecheck.
- Root `pnpm typecheck`, `pnpm lint`.
- Config and doc format checks, `git diff --check`.

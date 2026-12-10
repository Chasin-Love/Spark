# Chat Empty Time Greeting

The empty-state title of a new-conversation draft no longer shows the workspace or project name; it shows a greeting based on the user's local time. This copy reduces the misreading that "the system already created a task", and avoids binding the entry semantics to a specific project.

## Behavior

- The copy is chosen by the current local hour of the browser/renderer on the user's device, never the server, workspace, or remote host timezone.
- Time-of-day buckets:
  - `05:00-08:59`: early morning
  - `09:00-11:59`: morning
  - `12:00-13:59`: midday
  - `14:00-17:59`: afternoon
  - `18:00-22:59`: evening
  - `23:00-04:59`: late night
- The copy must go through `packages/ui`'s i18n locale; no user-visible strings hardcoded inside components.
- The title copy never inserts a workspace/project name, avoiding confusion with the current workspace, a remote workspace identity, or the phone remote-control context.
- The midday copy uses "take a break" semantics, avoiding further emphasis on pushing tasks forward.
- The afternoon copy uses the relaxed semantics of "leave the rest to the assistant", avoiding internet slang like "摸鱼" (slacking off) that could weaken professionalism in work contexts.
- The late-night copy briefly reminds the user to take care of themselves, without presuming they are already sleepy.

## Simplified Chinese copy

| Bucket | Copy                          |
| ---- | ------------------------------ |
| 早上 (early morning) | 早上好呀，新的一天开始啦       |
| 上午 (morning) | 上午好呀，有什么想让我帮忙的吗 |
| 中午 (midday) | 中午好呀，要不要先休息一下     |
| 下午 (afternoon) | 下午好呀，接下来交给我吧       |
| 晚上 (evening) | 晚上好呀，今天辛苦啦           |
| 夜深 (late night) | 夜深啦，别忘了照顾好自己哦     |

## English copy

English keeps the same per-bucket intent with natural native expressions, without translating Chinese modal particles word for word.

| Bucket        | Copy                                         |
| ------------- | -------------------------------------------- |
| Early morning | Morning, ready when you are                  |
| Morning       | Morning, how can I help?                     |
| Noon          | Noon break?                                  |
| Afternoon     | Good afternoon! Leave the rest to me.        |
| Evening       | Evening, nice work today                     |
| Late night    | It's late—remember to take care of yourself. |

## Visuals

- The title uses the UI default sans-serif font, never `font-serif`.
- Desktop keeps the original larger title hierarchy; the phone remote-control draft state keeps the compact title hierarchy.
- The copy must tolerate Chinese/English length differences, without relying on project-name concatenation or fixed widths.
- The empty-state Logo keeps the inline line-art graphic in the light theme; the dark theme uses `packages/ui/src/assets/Z.svg`, rendered mutually exclusively via theme classes, so the two graphics never occupy space together or get picked up by screen readers. The light line-art keeps its bottom fade mask and `opacity-70`; the dark asset carries its own gradient and opacity, and the shared mask or opacity must not be stacked on it again.

## Container widening and narrowing

The desktop title keeps the existing 20-30px fit range, measured from the title's own available width and the raw copy width; phone remote control keeps 20px. After hitting the minimum font size, long copy wraps naturally: no clipping, no ellipsis. Re-measure on language, persona-mode, and time-bucket switches.

The title font size is only a DOM layout projection. When the container changes width, fitting must complete before paint: it must not first wrap at the old size, push the title and the input below taller, then shrink back in a later frame. Delays or extra size animations must not mask that intermediate state.

```text
侧栏开关 / 拖动 → 容器宽度变化 → 同次布局通知测量并更新字号 → 绘制
语言 / 时段 / 职业模式 → React 提交文案 → layout effect 测量 → 绘制
```

## Regression acceptance

| ID    | Scenario                                                      | Assertion                                                                                              |
| ----- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| DGJ01 | Real desktop empty draft, right panel expanded, collapsed, and dragged; Chinese/English, light/dark themes | The title fits the current width the whole time; a title that can show on one line at the fitted size must never briefly become two lines; the input must not shift down and bounce back |
| DGJ02 | Real title component, container narrowed directly, continuously widened/narrowed, quickly reversed, language switched | Pre-paint layout sampling shows no extra line height from the old font size; the size restores when width restores; no ResizeObserver loop errors |
| DGJ03 | Phone Web compact title, 390px and narrower, Chinese/English, light/dark themes | Stays 20px; long copy wraps naturally, all text visible, no horizontal overflow |

DGJ01 uses `ui-shell/composer/draft-greeting-layout.test.ts`; DGJ02/03 use `packages/ui/test/browser/manual-review/pending/draft-greeting-layout.test.mjs`. Run evidence and platform boundaries are recorded in [Side Pane 覆盖矩阵 (Side Pane coverage matrix)](../testing/side-pane-tabs-e2e-coverage-matrix.md).

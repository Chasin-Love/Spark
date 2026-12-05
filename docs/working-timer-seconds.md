# Working Timer Display

## Current Contract

The running timer shows whole seconds, refreshing every 1000ms, e.g. Chinese `13 秒`, English `13s`. It floors to fully elapsed seconds, then splits into hours, minutes, seconds. The completed duration keeps its original format.

ChatLoading is the sole owner of the local display clock: the upstream `initialElapsedMs` calibrates this round's elapsed baseline, and `performance.now()` fills in the real elapsed time. Upstream updates do not rebuild the timer; same-round calibration must never move the timer backwards. The timer is cleaned up on stop or unmount, and a restart uses a new baseline. Desktop and mobile Web share the component; no new protocol, persistence or remote clock is added.

```text
Upstream elapsed → calibrate baseline → steady 1000ms refresh → whole seconds
Stop / unmount → clean up refresh
```

On 2026-10-30 it was changed to whole seconds with a 1000ms refresh. The old effect depended on the upstream elapsed value, cancelling and rebuilding the timer on every change. When upstream updated faster than the refresh period, the callback never ran. On 2026-11-03 the stalled timer was fixed by decoupling upstream updates from the timer lifecycle; the display uses whole seconds.

## Orbs Z Loading Icon

The "working" text uses normal weight `font-normal`, reusing `animated-gradient-text animated-gradient-text-foreground`, the same gradient colors and 4-second sweep cycle as thinking and tool calls, with no dedicated text sweep style. The whole-second timer and the Orbs Z icon independently keep their existing behavior.

The left side uses Orbs Z: a rotating dot-matrix sphere gradually converges into a dot-matrix Z, then scatters back to a sphere, on an 8.24-second cycle: rotate the sphere for 5 seconds, converge into Z over 1.296 seconds, hold 0.864 seconds, scatter back over 0.792 seconds, hold the sphere for the remaining 0.288 seconds, then start the next round. It reuses the design-provided point coordinates, spherical distribution, depth opacity and arc interpolation; the sphere radius was tuned from 7.5 to 8.5, the Z dot matrix was resampled on a 2px grid within the original glyph, using 28 points: dot diameter 1px, 1px clearance between adjacent horizontal/vertical grid points, and larger gaps kept at glyph stroke breaks空隙；球面独立保持 105 个采样点、半径 8.5 和每三个点显示一个的原有分布；28 个 Z 点均匀映射到球面索引，其余点在聚成 Z 时淡出、回到球体时恢复；20px SVG 下球体与 Z 圆点直径统一为 1px（半径 0.5），球体仅以透明度表达深度，旋转角速度为 0.8πrad/s，即每 2.5 秒一圈，不改变 5 秒球体停留时长。20px SVG 在 16px 图标槽内居中，保持文字对齐。颜色通过 `text-brand` 与 currentColor 跟随当前主题：Zai Light 为纯黑，Zai Dark 为纯白；球面深度透明度保持不变。逐帧仅更新 SVG 圆点属性，不触发 React 状态更新。每个实例独立持有动画帧，卸载时取消；减少动态效果模式显示静态 Z，并响应设置变化。整秒计时独立运行。

## Repeatable Acceptance

- Real component starting at 13000ms, upstream advancing elapsed every 50ms for 2 seconds: the display keeps increasing, exactly one refresh timer exists, and it must not stick at 13 seconds.
- After upstream stops updating, the local timer keeps advancing; a smaller upstream elapsed must not cause same-round regression, a larger one should recalibrate.
- No timer exists after stop; rerunning or remounting the same component uses a new initial elapsed value.
- Check whole-second, minute and hour carry at 0, 999, 1000, 59949, 59950, 60000, 3599950, 4673400ms; Chinese and English units follow the i18n format.
- Observe the full Orbs Z cycle and timer on desktop and mobile viewports, Zai Light / Zai Dark. Multiple instances on one screen animate independently; in reduced-motion mode the glyph is visible with no looping animation.

Controlled-component acceptance and desktop/mobile end-to-end acceptance are reported separately and do not substitute for each other.

# Renderer Performance Timeline Cleanup

## Background

On 2026-05-18, analyzing `Heap-20260518T115447.heapsnapshot`, the renderer page
`http://localhost:5174` had about 10,605,795 `native:PerformanceMeasure` entries in its heap,
about 1.2 GB of self size. The retention chain came from the native Performance timeline of `window.performance`,
not from business arrays, React Fiber or monitoring SDK span caches.

## Cause

The project uses the React 19.2 development build. React 19.2 enables React
Performance Tracks by default in development, recording component render and scheduling traces via `performance.measure(...)`.
When a development window goes a long time without refreshing, these entries keep accumulating in the browser Performance timeline.

The main cause of this heap was not monitoring SDK performance collection but the React development build's own writes to the
Performance timeline entry。

## Handling

At renderer startup, a periodic cleanup is enabled only in Vite dev mode:

- call `performance.clearMeasures()` every 10 seconds
- also call `performance.clearMarks()`
- not enabled in production builds, to avoid affecting live diagnostic data

This keeps the React development build behavior and does not monkey patch `performance.measure`, so the risk is low; the cost is that the
DevTools Performance panel can only see measures/marks from a recent short window.

## Verification suggestion

After long development sessions, check in the DevTools Console:

```js
performance.getEntriesByType("measure").length
```

That count should stay in a low range and no longer grow unboundedly with run time.

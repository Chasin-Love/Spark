# Troubleshooting: UI stuck loading

> **Status: historical troubleshooting record.** This document records a loading issue under the old store/task-stream architecture;
> the listed paths such as `memoryStore` and `outputStyleStore` no longer exist. Do not apply these steps to the current V4 UI.

## Symptoms
After the app starts, it stays in the main UI loading state

## Parts confirmed normal

✅ Service registration succeeded (per logs):
```
[rpc:register] channel "hooks"
[rpc:register] channel "memory"
[rpc:register] channel "output-style"
local services ready, all channels registered
```

✅ The newly added code has no syntax errors
✅ The Store was not called automatically

## Possible causes

### 1. Type errors in pre-existing code
Inspection found some type errors in pre-existing code (not our newly added code):
- Multiple type errors in `src/hooks/taskStreamEventHandlers.ts`

### 2. Browser cache issue

## Solutions

### Option 1: Clean and rebuild (recommended)

```bash
# 1. 停止当前进程（Ctrl+C）

# 2. 清理所有构建产物
cd E:\GitProject\z-code\z-code
rm -rf packages/desktop/out
rm -rf packages/ui/dist
rm -rf packages/services/dist
rm -rf packages/shared/dist

# 3. 清理依赖缓存
rm -rf node_modules/.cache
rm -rf packages/desktop/node_modules/.vite

# 4. 重新构建
pnpm run build

# 5. 启动（增加内存限制）
$env:NODE_OPTIONS="--max-old-space-size=4096"
pnpm run dev:desktop
```

### Option 2: Check the browser console

Open DevTools (F12) and check the Console tab:
1. Any JavaScript errors
2. Any failed network requests
3. Inspect the error stack

### Option 3: Temporarily remove the new code to test

If none of the above works, temporarily remove our newly added service registration to verify:

```typescript
// 在 packages/services/src/node.ts 中
// 注释掉这三行：
// .register(IHooksService, createHooksService())
// .register(IMemoryService, createMemoryService())
// .register(IOutputStyleService, createOutputStyleService())
```

Then rebuild and see whether it starts normally. If it starts, our code has the problem; if it still does not start, the cause is elsewhere.

## Collecting debug info

If the problem persists, collect the following:

1. **Screenshots of browser console errors**
2. **The complete startup log** (from the start to where it gets stuck)
3. **Whether the build has errors** (the output of `pnpm run build`)

## Where our code lives

If a rollback is needed:
- `packages/shared/src/hooks.ts`
- `packages/shared/src/memory.ts`
- `packages/shared/src/output-style.ts`
- `packages/services/src/hooks/`
- `packages/services/src/memory/`
- `packages/services/src/output-style/`
- `packages/ui/src/store/hooksStore.ts`
- `packages/ui/src/store/memoryStore.ts`
- `packages/ui/src/store/outputStyleStore.ts`

## Notes

The newly added services and Store have **no auto-initialization logic**; they only run when a UI component manually calls the `initialize` method. So in theory they should not affect app startup.

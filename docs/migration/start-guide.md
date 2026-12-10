# Development environment startup guide

## ✅ Problem solved

We fixed the service registration issue, and the app should now start normally.

### What was fixed

Added in `packages/services/src/node.ts`:
1. Imports of the interfaces and implementations of three new services
2. Registration of the service instances in `createLocalServiceCollection`

## 🚀 Startup steps

1. **Clean and rebuild** (recommended):
```bash
# clear caches
cd packages/desktop
rm -rf node_modules/.vite .vite

# back to the project root
cd ../..

# raise the memory limit and start
$env:NODE_OPTIONS="--max-old-space-size=4096"
pnpm run dev:desktop
```

2. **If you still hit memory problems**:
```powershell
# close all terminal windows
# open a new PowerShell
$env:NODE_OPTIONS="--max-old-space-size=4096"
pnpm run dev:desktop
```

## ✅ Completed features

All core architecture is done:

### Service layer
- ✅ Hooks service - manages Claude Code hooks configuration
- ✅ Memory service - manages the MEMORY.md file
- ✅ OutputStyle service - manages output styles

### Store layer
- ✅ hooksStore - Hooks state management
- ✅ memoryStore - Memory state management
- ✅ outputStyleStore - OutputStyle state management

### Config file locations
- Hooks: `<workspace>/.claude/settings.json`
- Memory: `<workspace>/MEMORY.md`
- OutputStyle: `~/.claude/output-styles/`

## 🎯 Remaining work

The remaining work is mainly the UI layer:
1. Migrate the settings page components
2. Verify the full functionality with integration tests

## 📝 Checking the app works

After startup, check the following:
- [ ] The app opens the main UI normally
- [ ] No TypeScript compile errors
- [ ] No service-related errors in the console

If you hit problems, check the console error logs.

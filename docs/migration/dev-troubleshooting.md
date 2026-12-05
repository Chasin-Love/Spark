# Dev Environment Troubleshooting

## Problem: Vite memory allocation failure

```
[vite] memory allocation of 668992 bytes failed
```

### Solution 1: raise the Node.js memory limit (recommended)

Run in Windows PowerShell:

```powershell
$env:NODE_OPTIONS="--max-old-space-size=4096"
pnpm run dev:desktop
```

Or run in CMD:

```cmd
set NODE_OPTIONS=--max-old-space-size=4096
pnpm run dev:desktop
```

### Solution 2: clear caches

```bash
# Clear the Vite cache
cd packages/desktop
rm -rf node_modules/.vite
rm -rf .vite

# Clear project-level caches
cd ../..
rm -rf node_modules/.cache

# Then restart
pnpm run dev:desktop
```

### Solution 3: restart the terminal

Sometimes closing the current terminal window and opening a new one fixes it.

## Problem: type errors

If you see type errors, try first:

```bash
# Rebuild the dependency packages
pnpm run build

# Or build only the shared package
cd packages/shared
pnpm run build
```

## Migrated features

We have successfully migrated the core architecture of these features:

- ✅ Hooks service and Store
- ✅ Memory service and Store
- ✅ OutputStyle service and Store

### Config file locations

- Hooks: `<workspace>/.claude/settings.json`
- Memory: `<workspace>/MEMORY.md`
- OutputStyle: `~/.claude/output-styles/`

### Follow-up work

The remaining work is mainly:
1. UI component migration
2. Service instance registration
3. Integration tests

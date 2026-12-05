# Hooks, Memory and OutputStyle migration progress

## ✅ Completed work

### 1. Type definition migration ✅
The following type definitions have been migrated to `packages/shared/src`:
- `hooks.ts` - Hooks-related type definitions
- `memory.ts` - Memory-related type definitions
- `output-style.ts` - OutputStyle-related type definitions

These types are exported from `packages/shared/src/index.ts` and can be used across the whole project.

### 2. Service layer migration ✅
All three services have been migrated, in line with the current project architecture:

#### Hooks service (`packages/services/src/hooks/`)
- `hooks.ts` - service interface definition and descriptor
- `hooksService.ts` - service implementation
  - Conversion of the hooks config format compatible with Claude Code
  - Supports reading, saving and enable/disable management of the hooks config
  - Config is saved in `<workspace>/.claude/settings.json`
  - Enabled state is saved in `<workspace>/.claude/settings.local.json`

#### Memory service (`packages/services/src/memory/`)
- `memory.ts` - service interface definition and descriptor
- `memoryService.ts` - service implementation
  - Supports loading memory files per agent
  - Case-sensitive file checks
  - Config is saved in `<workspace>/MEMORY.md`

#### OutputStyle service (`packages/services/src/output-style/`)
- `outputStyle.ts` - service interface definition and descriptor
- `outputStyleService.ts` - service implementation
  - 3 built-in styles: Default, Explanatory, Learning
  - Supports user-defined styles
  - Config is saved in `~/.claude/output-styles/`

### 3. Store migration ✅
All three Stores have been migrated, located in `packages/ui/src/store`:

#### `hooksStore.ts`
- State management: hooks list, enabled state, loading state
- Operations: add, update, delete, toggle enabled state
- Duplicate-load guard (inflightLoads)

#### `memoryStore.ts`
- State management: memory content, current agent ID
- Operations: load, save, clear
- Cached per workspace + agent

#### `outputStyleStore.ts`
- State management: style list, active style
- Operations: add, update, delete, set active style
- Built-in styles + user-defined styles

### 4. Service channel registration ✅
Added in `packages/shared/src/channels.ts`:
- `Hooks: "hooks"`
- `Memory: "memory"`
- `OutputStyle: "output-style"`

### 5. Service export config ✅
All services and interfaces are exported in `packages/services/src/index.ts`

### 6. Service instance registration ✅
In `packages/services/src/node.ts`:
- Import the interfaces and implementations
- Register the three new services in `createLocalServiceCollection`

## ⏳ Remaining work

### 7. UI component migration ⏳
The following components need to be migrated to `packages/ui/src/settings`:
- `SettingsHooks` - main Hooks settings component
- `HooksList` - Hooks list component
- `HooksConfiguration` - Hooks configuration component
- Memory and OutputStyle related components

### 8. Integration tests ⏳
After the above is done, we need to:
- Test reading and writing the hooks config
- Test reading and writing memory
- Test switching outputstyle
- Test integration with the Spark app-server system

### 9. Symlink support (optional) ⏳
If symlink support is needed, refer to:
- The `ensureSymlinkDirectory` function in `packages/services/src/skills/skillsService.ts`
- On Windows use `junction`, on other platforms use `dir`

## 🔧 Fixed issues

### Issue: app kept loading at startup
**Cause**: the services were created but not registered in the service container

**Solution**:
1. Import the service interfaces and implementations in `packages/services/src/node.ts`
2. Register the three new services in the `createLocalServiceCollection` function

**Modified files**:
- `packages/services/src/node.ts`
  - Added import statements
  - Added service registration to the ServiceCollection

## Architecture notes

### Config file locations
- **Hooks config**: `<workspace>/.claude/settings.json`
- **Hooks enabled state**: `<workspace>/.claude/settings.local.json`
- **Memory**: `<workspace>/MEMORY.md` (or the file name for another agent)
- **OutputStyle**: `.md` files under the `~/.claude/output-styles/` directory

### Current project config directory
The current project uses `~/.spark/v2/` as the main config directory, but workspace-level config still uses the `.claude/` directory under the workspace directory.

## Follow-up suggestions

1. **Priority order**:
   - First finish the Memory service layer (relatively simple)
   - Then finish the OutputStyle service layer
   - Finally finish the Store and component migration

2. **Adaptation suggestions**:
   - Follow the implementation style of `packages/services/src/skills/skillsService.ts`
   - Follow the symlink implementation of `packages/services/src/plugins/pluginsService.ts`
   - Use the service layer pattern of the current project, rather than using the Tauri API directly in the frontend

3. **Test strategy**:
   - First write unit tests to verify the service layer
   - Then run integration tests to verify the full flow
   - Finally run UI tests to verify user interaction

## Related files

### Old project reference
- `E:\GitProject\z-work\src\types\hooks.ts`
- `E:\GitProject\z-work\src\types\memory.ts`
- `E:\GitProject\z-work\src\types\output-style.ts`
- `E:\GitProject\z-work\src\stores\hooks.ts`
- `E:\GitProject\z-work\src\stores\memory.ts`
- `E:\GitProject\z-work\src\stores\output-style.ts`
- `E:\GitProject\z-work\src\services\hooks.ts`

### Files already migrated in the current project
- `packages/shared/src/hooks.ts`
- `packages/shared/src/memory.ts`
- `packages/shared/src/output-style.ts`
- `packages/services/src/hooks/hooksService.ts`

## Notes

1. **Symlink implementation**: on Windows the `junction` type is needed, on other platforms the `dir` type.

2. **Path handling**: make sure workspace paths are handled correctly, especially in remote workspace scenarios.

3. **Error handling**: exceptional cases such as missing files and insufficient permissions need proper handling.

4. **Performance**: consider a caching mechanism to avoid frequent file reads and writes.

# File menu

The file menu shows the current file's system-associated apps and exports the original copy. Directories follow the caller's original editor menu.

- System apps only query and open real local files; remote workspaces never hand paths to local apps.
- 应用列表属于当前目标和当次查询；切换路径或卸载后旧结果失效。
- Save reads via the owning workspace Host's \`stat/readFileRange\`, at most 50 MiB. Size and mtime are checked before and after the read, with no text decoding.
- \`saveFile\` is the only save port. The read completes before the save dialog opens, and the user may pick the source path; cancel is a normal result.
- The UI only maintains query and button busy state, holding no task/session/stream state.

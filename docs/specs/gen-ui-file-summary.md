# Conversation display of Visualize source files

## Behavior

The HTML of a valid visualize reference is the source file of the inline visualization. The conversation turn footer no longer shows an
HTML website card for the same file, and never counts it in the file change summary's file count, added lines, deleted lines or expanded list.
When filtering leaves no ordinary files, the whole change summary block (including the undo button) is hidden; with mixed changes the ordinary files stay.

Recognition reuses the Gen UI reference parser, supporting the Unicode, key=value and JSON forms. Only complete,
schema-valid absolute paths in the current turn's body match; code examples, invalid or unclosed references have no effect.
A complete reference is enough for dedup, without mounting the streaming visualization early. Paths match by full path, tolerating Windows
separators, and files are never hidden in bulk by basename, extension or a directory named visualizations.
Ordinary HTML, Markdown, Office/PDF and localhost website cards keep their original behavior.

## Data and timing

```text
current turn assistant body → existing Gen UI parser → HTML source file path
                                              ├→ filter turn-footer preview card
CLI fileChanges → existing detail read and cache → UI filter ─┴→ recompute visible summary
CLI rewind preview / apply ─────────────────────→ original whole-turn undo
```

The summary only holds aggregates, so the header cannot tell the concrete source file. When a valid reference exists, the collapsed state also reads the existing
fileChanges detail; until the read finishes the summary stays hidden, avoiding stats that include the source file showing then disappearing.
After switching turns, running-to-final transitions, summary count changes or undo, only the detail of the current request is used.
A failed request keeps the original summary and the retry-read entry, avoiding hiding ordinary files by mistake; errors go through the UI logger.

The CLI raw change trail, persisted data, undo precheck and apply are unmodified. Undo of mixed changes is still a whole-turn
undo, and the precheck dialog shows the full operation scope. File read authorization, Gen UI mounting and the sandbox lifecycle are unchanged.

Desktop and phone Web share the filter rules; phone still follows the existing HTML preview limits, adding no Gen UI
runtime. The desktop-continuous and web-remote-replayable transport, restore, owner and queue
are all unchanged. Remote paths match and read in the original workspaceIdentity / remoteSessionId context.

## Verification

| Scenario                                          | Assertion                                      |
| ------------------------------------------------- | ---------------------------------------------- |
| Only visualize HTML                               | Visualization kept, HTML card and the whole change summary disappear |
| visualize mixed with ordinary HTML/source         | Ordinary cards kept, stats and expanded list contain only ordinary files |
| Three reference forms, code examples, invalid/incomplete references, same name in different directories | Only full paths of valid references are excluded |
| Async detail, late old request, final/undo state changes, read failure | Source file stats never flash back, old detail never used; failure keeps the original entry |
| 390px / desktop, dark/light themes, phone compact mode | Filter semantics consistent, ordinary files still expandable |

Unit tests cover card candidates, async summary projection and turn-footer wiring; the existing
`node packages/desktop/scripts/gen-ui-e2e.mjs` uses real Electron, the Gen UI sandbox and the file summary
component to verify show and expand behavior. The fixture does not stand for real SSH or phone network restore verification.

# side-pane-full-view

Side Pane full view: the panel fills the window, the conversation becomes the first tab, and a floating input window floats above the panel tab. Behavior contract: \`docs/ui/side-pane-full-view.md\`.

Invariants:

- The only state owner is \`useSidePaneFullView\`, recorded by workspace + conversation owner in \`taskSidePaneMemory\`; sidebar, WorkspaceHeader, and floating-window visibility are all read-only derivations, never writing back original state.
- The conversation area has exactly one \`SessionPane\` instance; the host only changes positioning, not moving the DOM or remounting, so drafts and attachments stay single.
- It does not override the panel flex managed by react-resizable-panels: the library uses the sum of panels' \`offsetWidth\` as group size, and compressing to 0 would give resize NaN. Full view fills the Group via the panel frame's \`absolute inset-0\`.
- The controller object reference updates only on state change; it enters the memoized WorkspaceShellLayout.

Intersection:

- \`SessionPane\` / \`ConversationTimeline\` / \`V4WorkspaceChatArea\` read display form via \`useConversationPanePresentation\` and report run state, blocking interactions, and input area height; outside full view they read the default docked and behave unchanged.
- In floating form, \`ConversationTimeline\` reports the last turn via \`onLatestTurnSummaryChange\` (turnKey, run state, run duration, final answer, same render unit); \`SessionPane\` hands the duration to the single-line input placeholder and the turnKey / run state / answer to the host via \`reportFloatingStatus\`; the host records baselines per owner and advances answer bubbles (\`reduceFloatingAnswerBubbles\`): only finished turns appearing after the baseline pop, without requiring a running observation.
- The shortcut \`toggleSidePaneFullView\` is registered in the \`packages/shared/src/shortcutCommands.ts\` command table, and its handler registers only on desktop.

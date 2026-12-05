# Settings Form Layout

## Background

The settings page's new and edit forms keep the light card boundary but add no card background color. Rounded corners, border, and padding keep providing form grouping, while the transparent background avoids heavy nesting levels when entering a form from a list, keeping information density consistent across desktop and Web.

## Rules

- The form root container uses a natural `space-y-*` vertical layout and keeps the `rounded-xl border border-border p-4`
  card boundary, but no `bg-card` background; Subagent, MCP Server, Command, and Hook forms uniformly follow this rule.
- The description text under a form title uses `text-ui-base text-foreground-subtle`.
- Automation's scheduled-task and idle-task new/edit pages uniformly show a content-area title and subtitle after the breadcrumbs: the title uses
  `text-ui-xl font-semibold text-foreground`, the subtitle uses the auxiliary-info style above; the title switches by new/edit state,
  and the task name never replaces the page action title.
- Field labels use `text-ui-base font-medium text-foreground-subtle`.
- Plain fields use the existing `Input` / `Textarea` / `Select` components and `size="lg"`.
- Although the Subagent form's Model picker reuses the toolbar `ModelConfigSelect`, its trigger must use
  `bg-clip-border` to override the Button base `bg-clip-padding`, keeping the same input background boundary as a plain Select.
- Multi-line fields uniformly use the settings page's shared Textarea, applying
  `rounded-lg border border-input-border bg-input px-2 py-2` directly on the textarea root, with no styling-only wrapper container.
- `SelectTrigger` does not use `bg-clip-padding`, avoiding extra background-clipping layers for selectors inside transparent cards.
- Hook Runner uses a `size="lg"` Select consistent with Scope and Event; `process` and `command`
  stay mutually exclusive execution modes and keep driving the Args or Shell/Async fields below.
- New/edit resource forms reuse a unified action bar: Delete appears only in edit mode and sits on the left; Save and Cancel
  sit on the right, in the fixed order Save → Cancel. Narrow screens may stack the action bar vertically, but Save and Cancel
  stay right-aligned. Field hints sit above the action area and do not take the buttons' horizontal start.
- The Hook form's first row shows Scope, Event, and Runner side by side on desktop, falling back to a single column on narrow screens; Matcher and
  Command form the two-column execution config. Timeout, Status message, and Custom JSON go into the collapsed-by-default
  Advanced area, lowering the first-screen height.
- In the Hook list, the User / Workspace tabs and the new-session-effective notice share one row, with the notice right after the tabs,
  not pinned to the container's right edge; narrow screens may wrap. The notice uses plain auxiliary text, with no card background, border, radius, or block padding added.
- Hook resources uniformly use the `Anchor` icon in the settings sidebar, list items, and plugin capability details; the real Webhook
  channel keeps the `Webhook` icon.
- Name and scope must show as the same row's primary identity: the name field keeps the regular form width and does not fill the row; the scope uses the model settings "connection method" inline label + `SelectTrigger size="lg"` style pinned right, with the dropdown trigger at its text's natural width; narrow screens wrap naturally.
- Short identity fields in resource forms keep a consistent width: for example the MCP server's "name" and "type" and the command's "name" all use `w-48`.
- The bottom primary action area is right-aligned, the cancel button uses `ghost`, and the save button uses `default`; the primary action copy is uniformly "Save" in both new and edit scenes, never mixed with "Add" or "Create".
- The save button is uniformly enabled when the form is valid: required fields, name format, model selection, and JSON config all join instant validity checks;
  it stays disabled while a save request is in flight, preventing duplicate submits. Concrete error messages still come from submit validation or field interaction.
- The action area in the skills, MCP servers, commands, and other resource list headers places "New" first, then import, open-directory, refresh, and other auxiliary actions.
- The back-to-list button uses `variant="link" size="sm"` with a left-arrow icon, default `text-foreground-subtle`, hover `text-foreground` with no underline, and `-ml-2` to offset the visual indent, keeping the text aligned with the form content's left edge.
- Mode switches like form/JSON sit on the right of the title row, reusing the usage-statistics range-switch style: an `h-8 rounded-lg border border-border bg-background p-1` outer, with the selected item using `data-active:bg-secondary data-active:text-foreground`.
- The new MCP server type dropdown temporarily hides `Streamable HTTP`, because that transport type needs Agent-side support before opening.

## Current coverage

- Model settings: new model provider.
- MCP servers: new/edit MCP server.
- Commands: new/edit command.
- Subagent: new/edit user Subagent.
- Hook: new/edit user or workspace Hook.
- Automation: new/edit scheduled tasks and idle tasks.

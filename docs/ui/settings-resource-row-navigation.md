# Settings Resource List Row Navigation

## Scope

In Settings, the Commands, Subagents, MCP Servers and Hooks resource lists uniformly use the whole row as the edit entry, no longer showing a separate edit icon button. Memory's project rows and file rows and Skills' detail entry follow the same list drill-down interaction.

## Interaction Constraints

- Only Spark-managed, editable resource rows open an edit page; built-in, plugin-hosted and compatibility sources stay read-only.
- Clicking an editable row's non-action area opens its edit page.
- Editable rows are focusable and support `Enter`, `Space` to open the edit page.
- In-row switches, delete, authorize, model selection and other controls operate independently; clicking or keyboard use must not trigger row navigation.
- Editable rows explicitly use `cursor-default` for a plain arrow cursor, with uniform `hover:bg-hover` feedback; read-only rows do not masquerade as clickable entries.
- Desktop and mobile Web use the same row interactions, never depending on hover to discover the entry.
- All drillable Memory project rows and file rows use the same plain arrow cursor as other resource rows.
- Memory's project main area and file rows use `div[role="button"][tabindex="0"]`, reusing the resource rows' Enter / Space keyboard activation; the File Tree on a project row's right stays a separate Button.

## Edit Page Delete Entry

- The existing Command, Subagent, MCP Server and Hook resource edit pages uniformly show a delete entry at the form bottom; create pages do not.
- The delete entry follows Subagent: the left side uses `Button variant="link" size="lg"`, `px-0 text-destructive hover:text-destructive` and `Trash2 size-3.5`; the Save, Cancel action group stays right-aligned.
- List rows no longer repeat a delete button. Deletion still goes through each resource's existing confirm dialog, returning to the list on success.

## Subagent Row Info

- Subagents are already grouped by User, Plugin, Built-in, so rows no longer repeat a scope label.
- Rows keep showing the model (non-built-in items), tools, description, path and matching actions.

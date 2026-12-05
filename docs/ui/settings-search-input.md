# Settings Search Input

The Skills, Hooks, Commands, MCP, Subagents and plugin marketplace search boxes on the settings page uniformly reuse
`SettingsSearchInput`：

- `Input size="lg"`
- Height `h-9`
- Radius `rounded-xl`
- Left search icon `size-4`
- Input content left padding `pl-9`
- Color, border, Hover and Focus states inherit the standard `Input`

Pages may only control width and layout through the container class; the geometry above must not be overridden.

The status filter to the right of the Skills and Subagents search boxes uses the same `h-9 rounded-xl`, keeping same-row controls'
outlines consistent.

## Global Settings Search Entry

The sidebar's "搜索设置" ("Search settings") is a button that opens the search dialog, not the in-page search input above. Its height and radius match
the "返回工作区" ("Back to workspace") button: `Button size="lg"`, `rounded-xl`, 32px tall when expanded; in narrow-screen icon mode
both uniformly use `max-lg:size-10` (40px). When expanded, both use `px-1.5` (6px) horizontal padding,
a `size-4` icon and `gap-2` icon-text spacing, so icon and copy start at the same position. Keep the original border, color and
open-search-dialog behavior.

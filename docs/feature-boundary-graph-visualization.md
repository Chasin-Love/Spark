# Feature Boundary Graph Visualization

## Goal

Provide a readable view of the `feature-boundary-planner` semantic graph in `@spark/dev-docs`, replacing viewing the big graph in the conversation area. The page directly reads
`.agents/skills/feature-boundary-planner/references/zcode-feature-graph.yaml`, letting developers trace UI entries, state owners, services, persistence and delivery boundaries from capability nodes.

## Product Boundaries

- The graph takes the YAML as its sole data source; the page parses the YAML at build time and maintains no second hand-written node-relation dataset.
- It shows the full semantic graph by default, supports locating nodes by keyword and narrowing edges by relation level, and keeps canvas zoom, pan and fit-view.
- Selecting a node highlights only first-degree neighbors, and the detail pane shows node type, ID, aliases, docs, code seeds, invariants and direct relations.
- Endpoints referenced in the YAML but not declared in `nodes` show as "undeclared endpoint", with no auto-filled product semantics.
- The page is read-only: it does not modify the YAML and does not read static reachability as new product dependencies.

## Implementation Constraints

- Use the existing `@xyflow/react` and dev-docs theme tokens, compatible with light/dark themes and narrow layouts.
- A graph load failure shows a clear error state; layout is computed in the background, with a loading state on first paint.
- Node and detail interactions must support keyboard operation; the selected state is exposed via `aria-live`.
- Relations and node types use stable color/text combinations, never color alone to convey meaning.

## Verification Evidence

- Unit tests verify node/edge counts after YAML parsing, undeclared-endpoint preservation and direct-neighbor computation.
- `@spark/dev-docs` typecheck, lint, unit tests and production build must pass.

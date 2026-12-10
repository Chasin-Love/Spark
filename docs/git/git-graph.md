# Git Graph

Git Graph is the read-only commit graph entry in the Git actions dropdown, for viewing the current repo's recent commits, branch lanes, merge edges and refs.

## Design Boundary

- The UI only consumes structured data in pages through `IGitService.getCommitGraph({ workspacePath, maxCount, skip })`; it never calls the Git CLI directly.
- The services/repo layer uses `git log --all --topo-order --date-order` to read commits, parents, refs, authors and times.
- `layoutGitGraph(commits)` is a pure function: topo/date-sorted commits in, row coordinates, lanes, edge paths and truncation state out.
- The SVG renderer only draws nodes, lines, hover, selected and ref chips; an out-of-window parent is shown as a dashed edge for truncation.
- The UI uses `DESIGN.md` semantic tokens, adds no new graph library, and stays compatible with desktop and Web themes.
- The dialog keeps a fixed height. With few commits, the left graph-lane column background and right divider extend to the bottom of the list viewport; nodes and lines do not stretch. With many commits the list scrolls as one, keeping lanes and commit rows aligned.

## Current Limits

- Each page loads 50 commits by default; clicking "加载更多提交" ("Load more commits") reads the next page via `skip`; the repo layer allows at most 200 per page.
- The current entry is a dialog view; infinite scroll, search, checkout and diff linkage are not done for now.
- An empty repo returns an empty list, and the UI shows an empty state.

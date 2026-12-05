# Workspace Sidebar Scroll Mask

## Goal

When the workspace sidebar's workspace list shows a vertical scrollbar, apply top and bottom fading `mask-image` on the list scroll container itself, hinting that more content can be scrolled to above and below.

## Current Behavior

- The mask only shows when the workspace list content is taller than the viewport.
- The top mask shows while more content can be scrolled back to above; it disappears at the top.
- The bottom mask shows while more content can be scrolled to below; it disappears at the bottom.
- The mask acts only on the workspace list scroll area itself, not on the bottom account/settings footer.

## Implementation Location

- List scroll container and mask: `packages/ui/src/WorkspaceSidebar.tsx`

## Implementation Notes

- Use the scroll container's `scrollTop / clientHeight / scrollHeight` to decide whether it can still scroll up or down.
- Only while content can still scroll up or down does the scroll container keep the matching `mask-image`; at the boundary that direction's mask is removed.
- Listen to size changes of both the scroll container and the content container, so the mask state stays in sync after expanding a workspace, task count changes or window resizes.

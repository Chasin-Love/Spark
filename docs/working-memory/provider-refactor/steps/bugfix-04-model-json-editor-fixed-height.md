# Bugfix 04: Model JSON Editor Fixed Height

> Status: done

## Problem

The reasoning-tier Option Spec and Reasoning Mapping in the Model config dialog use multi-line JSON text.
The shared `Textarea` defaults to `field-sizing-content`, so when the Personal value is empty and the Effective JSON shows as
a placeholder, the input box auto-grows with the multi-line placeholder. A longer Mapping stretches the whole dialog content
and makes the JSON look like plain text scattered across the page.

## Target behavior

- The three JSON config items keep using the native editable `Textarea`, introducing no second JSON state or editor dependency;
- The JSON text boxes use one uniform fixed height, never changing with the value or placeholder line count;
- JSON beyond the height scrolls vertically inside the text box, with the dialog itself only handling scrolling between fields;
- When the Personal value is empty, the Effective JSON still only shows as a placeholder, never written into the Personal Overlay;
- Keep the monospace font, JSON markers, keyboard editing, theme and shared desktop/Web behavior.

## Root cause and fix

The root cause is not Config or Overlay: `JsonSlotEditor` only set a minimum height and a draggable resize, never overriding the shared
`Textarea`'s content-sized sizing.

The fix stays within `JsonSlotEditor`'s visual boundary: override to `field-sizing-fixed`, use a fixed height, disable manual
resize, and enable internal scrolling. JSON parsing, Draft, Effective Preview and save semantics must not be modified.

## Acceptance

- A long JSON value and a long Effective placeholder both leave the text box height unchanged;
- The three JSON text boxes have identical heights;
- The text box has a clear input boundary, scrolling internally when content overflows;
- Save and restore-default behavior is unchanged;
- UI unit tests, typecheck and lint pass.

## Implementation result

- `JsonSlotEditor` now uniformly uses a fixed height and internal vertical scrolling; a long value/placeholder no longer stretches the dialog;
- The three JSON fields keep reusing the same editor, changing nothing about the sparse Personal Overlay, Effective placeholder or restore-default semantics;
- Targeted tests explicitly assert `field-sizing-fixed`, the fixed height and `resize-none`; the corresponding implementation commit is `39cb217ca3`.

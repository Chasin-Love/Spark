// Data shapes between the design runtime and the host (docs/browser-use/2026-11-03-browser-design-mode-spec.md).
// Page-side scripts, host hooks and prompt assembly depend only on the types here; no host or React dependencies.

/** Runtime version: if the page already has the same version, reuse it; a different version is disposed before installing. */
export const DESIGN_RUNTIME_VERSION = "22";

/**
 * Caps for host-side parsing of page data: the page can forge anything, so overlong strings are truncated and overlong arrays drop extras;
 * at worst it becomes context the user can see and delete.
 */
export const DESIGN_PAGE_LIMITS = {
  /** Element text, nearby text, HTML fragments */
  longText: 6_000,
  url: 2_048,
  /** Selectors, XPath, titles, accessibility names, attribute values, CSS variable values */
  shortText: 500,
  /** Tag names, roles, style values, CSS variable names, scheme names, attribute names */
  token: 120,
  attributes: 24,
  cssVariables: 24,
  variants: 24,
  /** Multi-select element count, source-path depth */
  selection: 32,
  sourceDepth: 64,
  slideCount: 500,
  eventsPerMessage: 32,
} as const;

export interface PageElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageElementStyleSummary {
  color?: string;
  backgroundColor?: string;
  fontFamily?: string;
  fontSize?: string;
  fontWeight?: string;
  display?: string;
}

/** A readable snapshot of one element on the page; shared by element selection and design mode (rect in viewport CSS px). */
export interface PageElementSnapshot {
  pageUrl: string;
  pageTitle: string;
  tagName: string;
  role?: string;
  accessibleName?: string;
  selector?: string;
  xpath?: string;
  text?: string;
  nearbyText?: string;
  htmlExcerpt?: string;
  attributes?: Record<string, string>;
  rect?: PageElementRect;
  style?: PageElementStyleSummary;
  capturedAt: number;
}

/**
 * The currently editable values for a selected change (computed style), only the few a designer usually edits.
 * text null means the element has child elements and offers no text editing.
 */
export interface DesignEditableValues {
  text: string | null;
  color: string;
  /** The element's own background; "transparent" when transparent */
  background: string;
  /** The first opaque background found walking up; null when all are transparent (contrast computed against white) */
  backgroundColor: string | null;
  fontSize: string;
  fontWeight: string;
  textAlign: string;
  borderRadius: string;
  /** All four sides written out as "top right bottom left" */
  padding: string;
  /** computed opacity，0–1 */
  opacity: string;
}

export type DesignEditableProperty = Exclude<keyof DesignEditableValues, "backgroundColor">;

/** Classifies the selected element the way a designer would, deciding which controls the toolbar shows */
export type DesignElementKind = "button" | "heading" | "text" | "link" | "image" | "container";

/** One level down from `<html>`: the element's index among its parent's element children (ignoring the runtime's own nodes), its tag, and the parent's total element-child count */
export interface DesignSourceStep {
  tag: string;
  index: number;
  siblings: number;
}

/** Used to find the element when writing back to source: every level of the path must match and the last level's id / class must match too (sourceEdit) */
export interface DesignSourcePath {
  steps: DesignSourceStep[];
  id: string | null;
  className: string | null;
}

export interface DesignSelectedElement {
  element: PageElementSnapshot;
  editable: DesignEditableValues;
  kind: DesignElementKind;
  source: DesignSourcePath;
  /** Width/height (CSS px, rounded), shown read-only in the attribute panel */
  size: { width: number; height: number };
  /** The element's style attribute at read time; if write-back fails the host uses it to roll back the on-page preview */
  styleAttribute: string | null;
}

export type DesignInteractionMode = "off" | "select";

export interface DesignCssVariable {
  name: string;
  value: string;
}

/** Page signals deciding whether the design tools should auto-appear (readable without installing the runtime) */
export interface DesignPageSignals {
  /** The `<html data-zcode-design>` marker */
  isDesignDocument: boolean;
  cssVariableNames: string[];
  variants: string[];
  slideCount: number;
}

export interface DesignPageInfo {
  pageUrl: string;
  pageTitle: string;
  /** The `<html data-zcode-design>` marker */
  isDesignDocument: boolean;
  variants: string[];
  activeVariant: string | null;
  slideCount: number;
  currentSlide: number;
  cssVariables: DesignCssVariable[];
  /** Stage-style page: a few artboards sitting on a page-wide base color, which design mode already makes transparent in the preview (the host then drops the viewport frame and white base) */
  stageBackdrop: boolean;
}

export type DesignRuntimeEvent =
  /** The selection set changed (click to replace, Shift + click to add/remove, select the outer element, restore by selector after refresh); the last one is the primary selection */
  | { type: "selection-changed"; selections: DesignSelectedElement[] }
  | { type: "slide-changed"; index: number; count: number }
  /** Esc on the page exits picking. The page can forge these messages, so nothing here may trigger a write-back (!3450 CR-01) */
  | { type: "mode-changed"; mode: DesignInteractionMode }
  /** The stage-style judgment changed after resize (only affects the host frame and base color) */
  | { type: "stage-changed"; stageBackdrop: boolean };

export type DesignRuntimeCommand =
  | { type: "set-mode"; mode: DesignInteractionMode }
  /** Sets the selection set by selector (restore after refresh, host clearing); missing ones are skipped; the result is a list shaped like selection-changed */
  | { type: "set-selection"; selectors: string[] }
  /** Sets an element's style attribute directly (preview and undo both go through it); null removes the attribute. Result is found-or-not */
  | { type: "set-element-style"; selector: string; style: string | null }
  /** Preview when the panel edits values: sets a few properties on the element's current style. Result is found-or-not */
  | { type: "set-element-properties"; selector: string; styles: Record<string, string> }
  /** Preview for panel text edits; restores text on undo / redo (textContent, one-to-one with the source text) */
  | { type: "set-element-text"; selector: string; text: string }
  /** Selects the outer element of the current primary selection (up to body) */
  | { type: "select-parent" }
  /** Wholesale replacement: set variables absent from the table are removed, so an empty table restores */
  | { type: "set-css-variables"; values: Record<string, string> }
  /** null means show all schemes */
  | { type: "set-variant"; variant: string | null }
  | { type: "go-to-slide"; index: number }
  /** Hides all overlays and scrolls the element into the viewport; the result is the element's current rect, null when not found */
  | { type: "locate-for-capture"; selector: string }
  | { type: "end-capture" }
  | { type: "read-info" }
  /** The current document's random token: differs per installed document (refresh, navigating back to the same address), used to tell whether the page changed during an async operation */
  | { type: "read-document-token" }
  | { type: "dispose" };

export type DesignRuntimeReply<T = unknown> =
  | { ok: true; result: T }
  | { ok: false; reason: "missing" | "invalid" };

/** Panel controls derived from CSS variables (numeric or color) */
export type DesignTweakControl =
  | {
      id: string;
      label: string;
      type: "number";
      value: number;
      step: number;
      unit?: string;
    }
  | { id: string; label: string; type: "color"; value: string };

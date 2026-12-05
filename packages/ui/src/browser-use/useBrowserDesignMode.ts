import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { IFileService } from "@spark/services";
import { browserPreviewSourceUrl } from "@spark/shared";
import {
  buildCssVariableTweakControls,
  DESIGN_PAGE_LIMITS,
  formatTweakValue,
  type DesignInteractionMode,
  type DesignPageInfo,
  type DesignPageSignals,
  type DesignRuntimeCommand,
  type DesignRuntimeEvent,
  type DesignSelectedElement,
  type PageElementRect,
} from "@spark/design-runtime";
import {
  DESIGN_STYLE_CSS_NAMES,
  toDesignPageKey,
  type DesignStyleProperty,
} from "@/browser-use/browserDesignProperties.js";
import {
  useBrowserDesignRuntime,
  type DesignRuntimeWebview,
} from "@/browser-use/useBrowserDesignRuntime.js";
import { useBrowserDesignSourceWriter } from "@/browser-use/useBrowserDesignSourceWriter.js";
import { toast } from "@/components/ui/toast.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import {
  createWebElementContextId,
  dispatchWebElementContextAddToChat,
  dispatchWebElementContextRemoveFromChat,
  subscribeWebElementContextsRemoved,
} from "@/lib/webElementContext.js";
import { logger } from "@/logger.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { requestPluginStoreOpen } from "@/lib/pluginStoreNavigation.js";
import { useScopedPluginManagementStore } from "@/store/pluginManagementStore.js";

const DESIGN_PLUGIN_ID = "design@zcode-plugins-official";

// The design tools' state owner (docs/browser-use/2026-11-03-browser-design-mode-spec.md): one copy per browser tab.
// The selection set follows the page runtime's reports (the host only mirrors); selected elements enter the input box as web element references;
// values changed in the properties panel are written back to the source file directly via useBrowserDesignSourceWriter, where undo also lives.

/** Which workspace's input box element references land in (the same exit as the Agent tab's "pick element") */
export interface DesignChipTarget {
  workspacePath: string;
  workspaceIdentity?: string;
}

function isLocalPage(url: string): boolean {
  try {
    // Local HTML appears in the webview as a zcode-html:// preview address; restore it to the source file:// before judging
    const { hostname, protocol } = new URL(browserPreviewSourceUrl(url));
    return (
      protocol === "file:" ||
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

/**
 * The condition for the design tools to appear automatically: the page carries `data-zcode-design`; or it is a local page (file:// / localhost) with
 * :root CSS variables, data-variant schemes or section.slide. Many ordinary websites also declare :root variables, so these items are checked only on local pages.
 */
export function shouldAutoShowDesignTools(signals: DesignPageSignals, pageUrl: string): boolean {
  if (signals.isDesignDocument) return true;
  return (
    isLocalPage(pageUrl) &&
    (signals.cssVariableNames.length > 0 || signals.variants.length > 0 || signals.slideCount > 0)
  );
}

const selectorOf = (selection: DesignSelectedElement) => selection.element.selector ?? "";

/**
 * Element-reference reconciliation is serial: one stuck step, and every later pick stops reaching the input box (reproduced on a real machine 11-05).
 * The webview's executeJavaScript may never return while the page navigates, so the page command and the screenshot each get a cap,
 * and a timeout is treated as failure (no document token readable means this reference is not added; a screenshot timeout means text only). main's frame capture has its own 15-second timeout; this is slightly longer.
 */
const PAGE_COMMAND_DEADLINE_MS = 3_000;
const CAPTURE_DEADLINE_MS = 20_000;

function withDeadline<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

export function useBrowserDesignMode({
  captureElement,
  chipTarget,
  currentUrl,
  fileService,
  onSelectModeStart,
  isVisible,
  probeEnabled,
  remoteSessionId,
  workspaceIdentity,
  webview,
  webviewGeneration,
}: {
  /** main crops a frame by the viewport rect; undefined when the host cannot, and the reference carries text only */
  captureElement?: (rect: PageElementRect) => Promise<ArrayBuffer | null>;
  /** null when there is no workspace (Agent tab etc.); picks do not enter the input box */
  chipTarget: DesignChipTarget | null;
  currentUrl: string;
  /** The file service used to write back to the local source file (file:// always goes local) */
  fileService: IFileService | undefined;
  /** The callback before entering click-picking; the host uses it to cancel an in-progress element-chip selection (both intercept page clicks) */
  onSelectModeStart?: () => void;
  isVisible: boolean;
  probeEnabled: boolean;
  remoteSessionId?: string | null;
  workspaceIdentity?: string;
  webview: DesignRuntimeWebview | null;
  webviewGeneration: number;
}) {
  const { intl } = useSparkIntl();
  const pageKey = toDesignPageKey(currentUrl);
  // An element reference's workspaceKey has a value locally too, so it must not be treated as a remote identity, or local queries would go through the disconnected proxy.
  const {
    services: { pluginManagementService },
    rpcReady,
  } = useWorkspaceServicesResolution(chipTarget?.workspacePath, remoteSessionId, workspaceIdentity);
  const pluginStore = useScopedPluginManagementStore(pluginManagementService);
  const pluginEnabled = pluginStore(
    (state) =>
      state.workspacePath === chipTarget?.workspacePath &&
      state.workspaceIdentity === (workspaceIdentity?.trim() || null) &&
      state.plugins.some((plugin) => plugin.id === DESIGN_PLUGIN_ID && plugin.enabled),
  );
  const initializePlugin = useCallback(async () => {
    if (!probeEnabled || !chipTarget || !rpcReady) return;
    await pluginStore.getState().initialize({
      workspacePath: chipTarget.workspacePath,
      workspaceIdentity,
      pluginService: pluginManagementService,
    });
  }, [chipTarget, pluginManagementService, pluginStore, probeEnabled, rpcReady, workspaceIdentity]);
  useEffect(() => {
    void initializePlugin();
  }, [initializePlugin]);
  const confirm = useConfirmDialog();
  const pendingSelection = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => {
      // Plugin queries and install prompts belong to the tab/page that initiated them; after a switch, old results must not navigate or enter picking.
      pendingSelection.current?.abort();
      pendingSelection.current = null;
    },
    [chipTarget, isVisible, pageKey, pluginManagementService, workspaceIdentity],
  );
  const [signals, setSignals] = useState<{ pageKey: string; signals: DesignPageSignals } | null>(
    null,
  );
  const [mode, setModeState] = useState<DesignInteractionMode>("off");
  const [panelOpen, setPanelOpen] = useState(false);
  const [pageInfo, setPageInfo] = useState<DesignPageInfo | null>(null);
  const [selections, setSelections] = useState<readonly DesignSelectedElement[]>([]);
  /** The selected elements can all be found in the source (writable back directly); null means still checking */
  const [writable, setWritable] = useState<boolean | null>(null);
  /** Whether the primary selected element's text is editable in the panel (the source contains only text) */
  const [textWritable, setTextWritable] = useState(false);
  /** The source file is unreadable (not UTF-8, too large, read error): the panel explains why, rather than calling it "element mismatch" */
  const [sourceUnreadable, setSourceUnreadable] = useState(false);
  const [variablePreview, setVariablePreviewState] = useState<Record<string, string>>({});
  const [variant, setVariantState] = useState<string | null>(null);
  const [slide, setSlide] = useState({ index: 0, count: 0 });

  const autoToolsVisible =
    signals?.pageKey === pageKey && shouldAutoShowDesignTools(signals.signals, currentUrl);
  // Only a design-draft page (a design artifact) gets the design tool row, the dark canvas, schemes and paging
  const toolsVisible = probeEnabled && pluginEnabled && autoToolsVisible;
  // A human tab's "pick element" is this same click-picking on any page (unified 11-06, replacing the old element picker):
  // ordinary web pages also install the runtime while picking is on, and the adjust panel decides editable vs read-only by whether the page can be written back
  const runtimeActive = pluginEnabled && (toolsVisible || (probeEnabled && mode !== "off"));

  // Async callbacks (injection done, screenshot back, write-back done) read the latest values, not the stale state in closures
  const latest = useRef({ mode, selections, variablePreview, variant, pageKey, toolsVisible });
  latest.current = { mode, selections, variablePreview, variant, pageKey, toolsVisible };
  const runRef = useRef<((command: DesignRuntimeCommand) => Promise<unknown>) | null>(null);
  const runLatest = useCallback(
    (command: DesignRuntimeCommand) => runRef.current?.(command) ?? Promise.resolve(null),
    [],
  );

  const pushVariables = useCallback(
    (values: Record<string, string>) => {
      latest.current.variablePreview = values;
      setVariablePreviewState(values);
      void runLatest({ type: "set-css-variables", values });
    },
    [runLatest],
  );
  const setVariablePreview = useCallback(
    (name: string, value: string | null) => {
      const next = { ...latest.current.variablePreview };
      if (value === null) delete next[name];
      else next[name] = value;
      pushVariables(next);
    },
    [pushVariables],
  );

  const writer = useBrowserDesignSourceWriter({
    fileService,
    pageKey,
    pageUrl: currentUrl,
    run: runLatest,
    setVariablePreview,
  });
  const { checkWritable } = writer;

  // ---- selection -> element references in the input box ----
  // When the selection set changes, reconcile once: deselected ones are withdrawn, newly selected ones are added after a screenshot. Serial execution, the same element never added twice;
  // if the selection was cancelled or the page changed documents mid-screenshot, nothing is added (the next reconciliation recomputes by the selection at that time).
  const chipsRef = useRef(new Map<string, string>());
  // When no input box can accept, hint only once: within one picking round, write-backs / undos re-read the selection repeatedly and must not pop again (reset on detachChips)
  const noTargetNotifiedRef = useRef(false);
  const chipQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  // Bugfix (11-05 "picked element not entering the input box"): reconciliation is a serial queue, and on page navigation / auto-refresh the webview's executeJavaScript
  // may never return, the stuck step keeping every later selection out of the input box. Each new document (runtime installed) starts a new generation and the queue restarts,
  // and old tasks exit when they find the generation changed after any await.
  const chipGenerationRef = useRef(0);
  const enqueueChips = useCallback((task: (alive: () => boolean) => Promise<void>) => {
    const generation = chipGenerationRef.current;
    chipQueueRef.current = chipQueueRef.current
      .then(() => task(() => chipGenerationRef.current === generation))
      .catch((error: unknown) => {
        logger.warn("[BrowserDesign] Element reference reconciliation failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }, []);
  const resetChipQueue = useCallback(() => {
    chipGenerationRef.current += 1;
    chipQueueRef.current = Promise.resolve();
  }, []);
  const captureSelection = useCallback(
    async (selector: string): Promise<ArrayBuffer | null> => {
      if (!captureElement || !selector) return null;
      try {
        const rect = (await runLatest({
          type: "locate-for-capture",
          selector,
        })) as PageElementRect | null;
        if (!rect || rect.width <= 0 || rect.height <= 0) return null;
        return await captureElement(rect);
      } catch (error) {
        // The screenshot is only supplementary: on failure the reference carries text only, as usual
        logger.warn("[BrowserDesign] Element screenshot failed, attaching text only", {
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      } finally {
        await runLatest({ type: "end-capture" });
      }
    },
    [captureElement, runLatest],
  );
  // When the selection changes, reconcile on the spot (synchronously): deselected ones are withdrawn, newly selected ones enter the input box immediately as text references;
  // the screenshot is slow (main's frame capture can take a dozen seconds), so it goes into the serial queue and is patched onto that reference by the same id when back - the reference does not wait for the screenshot (11-05 feedback).
  const reconcileChips = useCallback(() => {
    // No input box can accept (no workspace, or the input box rejects references): hint only once per picking round (!3548 rounds four and five)
    const notifyNoTarget = () => {
      if (noTargetNotifiedRef.current) return;
      noTargetNotifiedRef.current = true;
      toast(intl.formatMessage({ id: "browser.design.contextUnavailable" }), {
        variant: "warning",
        position: "bottom-center",
        dedupeKey: "browser-design-context-unavailable",
      });
    };
    if (!chipTarget) {
      if (latest.current.selections.length > 0) notifyNoTarget();
      return;
    }
    const wanted = new Set(latest.current.selections.map(selectorOf));
    for (const [selector, id] of chipsRef.current) {
      if (wanted.has(selector)) continue;
      dispatchWebElementContextRemoveFromChat({ id, ...chipTarget });
      chipsRef.current.delete(selector);
    }
    let accepted = false;
    let rejected = false;
    for (const selection of latest.current.selections) {
      const selector = selectorOf(selection);
      if (!selector || chipsRef.current.has(selector)) continue;
      const id = createWebElementContextId();
      // inline: appears as an element token inside the input box body (interleaves with text like a Skill)
      const payload = { ...selection.element, id, ...chipTarget, inline: true };
      if (!dispatchWebElementContextAddToChat(payload)) {
        rejected = true;
        notifyNoTarget();
        continue;
      }
      accepted = true;
      chipsRef.current.set(selector, id);
      enqueueChips(async (alive) => {
        const readToken = () =>
          withDeadline(runLatest({ type: "read-document-token" }), PAGE_COMMAND_DEADLINE_MS, null);
        const token = await readToken();
        if (!alive() || chipsRef.current.get(selector) !== id) return;
        const screenshot = await withDeadline(
          captureSelection(selector),
          CAPTURE_DEADLINE_MS,
          null,
        );
        if (!alive() || !screenshot || chipsRef.current.get(selector) !== id) return;
        // The page changed documents mid-screenshot: what was captured may be another page, so do not patch
        if (typeof token !== "string" || (await readToken()) !== token) return;
        if (!alive() || chipsRef.current.get(selector) !== id) return;
        dispatchWebElementContextAddToChat(
          { ...payload, screenshot: { data: screenshot, mimeType: "image/png" } },
          { updateOnly: true },
        );
      });
    }
    // Reset only when this round was fully accepted: a later rejection must re-hint; on mixed success/failure do not reset, or the next re-read pops again
    // (UI picking adds only one element per reconciliation; "mixed success/failure" is a fallback, e.g. after restoring multi-select the input box rejects just one illegal entry)
    if (accepted && !rejected) noTargetNotifiedRef.current = false;
  }, [captureSelection, chipTarget, enqueueChips, intl, runLatest]);
  /** Exiting picking, changing pages: references already in the input box stay, they just stop following the selection */
  const detachChips = useCallback(() => {
    chipsRef.current.clear();
    noTargetNotifiedRef.current = false;
  }, []);

  // A reference in the input box was deleted / sent: the page side syncs (input box and selection stay consistent)
  useEffect(() => {
    if (!chipTarget) return;
    return subscribeWebElementContextsRemoved(chipTarget, (ids, reason) => {
      const removed = new Set<string>();
      for (const [selector, id] of chipsRef.current) {
        if (ids.includes(id)) removed.add(selector);
      }
      if (removed.size === 0) return;
      for (const selector of removed) chipsRef.current.delete(selector);
      // Sent with a message: only the reference is forgotten, the selection stays (clicking the same element re-references it); user deleted: the page deselects along with it
      if (reason !== "user") return;
      const selectors = latest.current.selections
        .map(selectorOf)
        .filter((selector) => !removed.has(selector));
      void runLatest({ type: "set-selection", selectors });
    });
  }, [chipTarget, runLatest]);

  // ---- whether the selection can be written back: checked once against the current source on every selection change, and a result not matching the current selection is dropped ----
  const checkGenerationRef = useRef(0);
  const checkedKeyRef = useRef("");
  const refreshWritable = useCallback(
    (items: readonly DesignSelectedElement[]) => {
      const generation = ++checkGenerationRef.current;
      if (items.length === 0) {
        checkedKeyRef.current = "";
        setWritable(null);
        setTextWritable(false);
        return;
      }
      // When the same element set is re-read (after write-back, undo), keep the last result so the panel does not flash "matching source"
      const key = items.map(selectorOf).join("\n");
      if (key !== checkedKeyRef.current) setWritable(null);
      checkedKeyRef.current = key;
      void checkWritable(items).then(({ elements, readable }) => {
        if (generation !== checkGenerationRef.current) return;
        const all = readable && elements.every((element) => element.located);
        setWritable(all);
        setSourceUnreadable(!readable);
        // Editing text in the panel is open only for single selection where the element's source contains only text (!3450 SG-01)
        setTextWritable(all && elements.length === 1 && elements[0]?.textWritable === true);
      });
    },
    [checkWritable],
  );

  const applySelections = useCallback(
    (items: readonly DesignSelectedElement[]) => {
      latest.current.selections = items;
      setSelections(items);
      // On a design-draft page, clicking an element opens the properties panel showing it (same even if the panel was closed before, 11-05 feedback);
      // on ordinary web pages, picking is for adding the element to the chat, so the panel does not auto-pop and block the page - click "adjust panel" to edit (11-11 user feedback)
      if (items.length > 0 && latest.current.toolsVisible) setPanelOpen(true);
      refreshWritable(items);
      reconcileChips();
    },
    [reconcileChips, refreshWritable],
  );

  // After a write-back / undo, re-read the selected elements by their selectors: the panel shows the page's actual values (the only source), not something assembled host-side
  const rereadSelections = useCallback(() => {
    const selectors = latest.current.selections.map(selectorOf);
    if (selectors.length > 0) void runLatest({ type: "set-selection", selectors });
  }, [runLatest]);
  const {
    commitElements: writeElements,
    commitVariable,
    isOwnWrite,
    undo: undoWrite,
    redo: redoWrite,
  } = writer;
  // When write-back fails, the page is reverted by the writer against the source read this time (!3450 SG-02, Q-design-rollback-baseline);
  // an expired task from another page (stale) touches nothing, not even issuing a re-read
  const commitElements = useCallback(
    async (edits: Parameters<typeof writeElements>[0]) => {
      const result = await writeElements(edits);
      if (result !== "stale") rereadSelections();
      return result;
    },
    [rereadSelections, writeElements],
  );
  const undo = useCallback(async () => {
    if ((await undoWrite()) === "written") rereadSelections();
  }, [rereadSelections, undoWrite]);
  const redo = useCallback(async () => {
    if ((await redoWrite()) === "written") rereadSelections();
  }, [redoWrite, rereadSelections]);

  const handleEvent = useCallback(
    (event: DesignRuntimeEvent) => {
      switch (event.type) {
        case "selection-changed":
          applySelections(event.selections);
          return;
        case "slide-changed":
          setSlide({ index: event.index, count: event.count });
          return;
        case "mode-changed":
          // Esc pressed in the page exits picking
          if (event.mode === "off") {
            setModeState("off");
            setPanelOpen(false);
            void runLatest({ type: "set-selection", selectors: [] });
            detachChips();
          }
          return;
        case "stage-changed":
          // The stage judgment changed after a resize: the host's outer frame and the webview base color follow the page (!3450 CR-02)
          setPageInfo((info) => (info ? { ...info, stageBackdrop: event.stageBackdrop } : info));
          return;
      }
    },
    [applySelections, detachChips, runLatest],
  );

  const lastInstalledKeyRef = useRef<string | null>(null);
  const handleInstalled = useCallback(
    (info: DesignPageInfo) => {
      setPageInfo(info);
      setSlide({ index: info.currentSlide, count: info.slideCount });
      const run = runRef.current;
      const state = latest.current;
      const infoKey = toDesignPageKey(info.pageUrl);
      const switchedPage =
        lastInstalledKeyRef.current !== null && lastInstalledKeyRef.current !== infoKey;
      const samePage = lastInstalledKeyRef.current === infoKey;
      // New document: all previously queued reconciliations (possibly stuck on the old document's command) are voided
      resetChipQueue();
      lastInstalledKeyRef.current = infoKey;
      // After a refresh the source is the truth: previous variable preview values were either written into the source or changed by someone else, and no longer overlay the page
      latest.current.variablePreview = {};
      setVariablePreviewState({});
      // Switched to another page: exit picking, collapse the panel, reset the scheme - start from scratch as when entering a new page (!3548 CR-01)
      if (switchedPage) {
        latest.current.mode = "off";
        latest.current.variant = null;
        setModeState("off");
        setPanelOpen(false);
        setVariantState(null);
      }
      // Page changed: clear the host-side selection along with it, so refreshing this new page later does not push the old page's selectors back in (!3548 round two CR-01)
      // Fallback: on a page change, unbind references and reset the one-time hint regardless of remaining selection. Normal paths never reach here - every picking-exit path
      // (setMode, mode-changed, runtime uninstalled, pageKey page change) already calls detachChips first; this only guards against future changes missing it (!3548 round seven)
      if (!samePage) detachChips();
      if (!samePage && state.selections.length > 0) {
        latest.current.selections = [];
        setSelections([]);
        setWritable(null);
        setTextWritable(false);
        setSourceUnreadable(false);
      }
      if (!run) return;
      void run({ type: "set-mode", mode: state.mode });
      if (state.variant !== null) void run({ type: "set-variant", variant: state.variant });
      // After a same-page refresh (e.g. the Agent edited the file), restore the selection by selectors; a page change clears it
      // (when the runtime is reused at the same version, the page may still hold selections the host no longer recognizes, e.g. after the browser view remounts - cleared here too)
      if (samePage && state.selections.length > 0) {
        void run({ type: "set-selection", selectors: state.selections.map(selectorOf) });
      } else {
        void run({ type: "set-selection", selectors: [] });
      }
    },
    [detachChips, resetChipQueue],
  );

  const handleSignals = useCallback((next: DesignPageSignals, url: string) => {
    setSignals({ pageKey: toDesignPageKey(url), signals: next });
  }, []);

  const { run } = useBrowserDesignRuntime({
    active: runtimeActive,
    onEvent: handleEvent,
    onInstalled: handleInstalled,
    onSignals: handleSignals,
    probeEnabled: probeEnabled && pluginEnabled,
    webview,
    webviewGeneration,
  });
  runRef.current = run;

  // When the runtime is uninstalled (leaving the design draft and not picking), the page is already restored by dispose, and the host-side temporary state is cleared along with it
  useEffect(() => {
    if (runtimeActive) return;
    setModeState("off");
    setPanelOpen(false);
    setSelections([]);
    latest.current.selections = [];
    setVariablePreviewState({});
    setVariantState(null);
    setPageInfo(null);
    lastInstalledKeyRef.current = null;
    detachChips();
  }, [detachChips, runtimeActive]);

  const setMode = useCallback(
    (next: DesignInteractionMode) => {
      const target = latest.current.mode === next ? "off" : next;
      // Do not open the panel when entering picking; it appears only after an element is selected (11-05 user feedback: with nothing selected the panel is empty and still blocks the artboard)
      if (target !== "off") onSelectModeStart?.();
      setModeState(target);
      void run({ type: "set-mode", mode: target });
      if (target === "off") {
        // Exiting picking = exiting design mode: the panel collapses along with it (11-05 feedback)
        setPanelOpen(false);
        void run({ type: "set-selection", selectors: [] });
        detachChips();
      }
    },
    [detachChips, onSelectModeStart, run],
  );

  const requestSelectMode = useCallback(async () => {
    if (!isVisible || !probeEnabled || pendingSelection.current) return;
    if (latest.current.mode !== "off") {
      setMode("select");
      return;
    }
    const controller = new AbortController();
    pendingSelection.current = controller;
    try {
      await initializePlugin();
      if (controller.signal.aborted) return;
      const state = pluginStore.getState();
      if (!chipTarget || !rpcReady || state.error) {
        logger.warn("[browser-design] Cannot read the Design plugin state", { rpcReady, error: state.error });
        toast(intl.formatMessage({ id: "browser.design.pluginCheckFailed" }), {
          variant: "warning",
        });
        return;
      }
      if (state.plugins.some((plugin) => plugin.id === DESIGN_PLUGIN_ID && plugin.enabled)) {
        setMode("select");
        return;
      }
      const confirmed = await confirm(
        {
          title: intl.formatMessage({ id: "browser.design.pluginRequired.title" }),
          description: intl.formatMessage({ id: "browser.design.pluginRequired.description" }),
          confirmLabel: intl.formatMessage({ id: "browser.design.pluginRequired.action" }),
          testId: "browser-design-plugin-required",
          showKeyboardHints: false,
        },
        controller.signal,
      );
      if (confirmed && !controller.signal.aborted) requestPluginStoreOpen(DESIGN_PLUGIN_ID);
    } finally {
      if (pendingSelection.current === controller) pendingSelection.current = null;
    }
  }, [
    chipTarget,
    confirm,
    initializePlugin,
    intl,
    isVisible,
    pluginStore,
    probeEnabled,
    rpcReady,
    setMode,
  ]);

  const stopSelecting = useCallback(() => {
    if (latest.current.mode !== "off") setMode("select");
  }, [setMode]);

  // An SPA changing routes (pushState, forward/back) does not re-inject the runtime: an address change is treated as a page change, exiting picking (!3548 round three)
  const lastPageKeyRef = useRef(pageKey);
  useEffect(() => {
    // When reading the address fails it briefly falls back to about:blank (mid-navigation, guest reattach): not treated as a page change, avoiding a false exit when the same page reattaches
    if (lastPageKeyRef.current === pageKey || pageKey.startsWith("about:")) return;
    lastPageKeyRef.current = pageKey;
    stopSelecting();
  }, [pageKey, stopSelecting]);

  const selectParent = useCallback(() => {
    void run({ type: "select-parent" });
  }, [run]);

  // ---- panel value changes: the preview applies to all selected elements; the commit writes back to the source file ----
  const previewStyle = useCallback(
    (property: DesignStyleProperty, value: string) => {
      for (const selection of latest.current.selections) {
        void run({
          type: "set-element-properties",
          selector: selectorOf(selection),
          styles: { [DESIGN_STYLE_CSS_NAMES[property]]: value },
        });
      }
    },
    [run],
  );
  /**
   * Editing text in the panel (single selection, source contains only text). Text read back from the page is truncated to DESIGN_PAGE_LIMITS.longText,
   * and text truncated at the cap is not editable: the write-back would replace the whole segment with the truncated value, losing the tail (!3450 CR-03).
   */
  const commitText = useCallback(
    async (text: string) => {
      const primary = latest.current.selections.at(-1);
      if (!primary || latest.current.selections.length !== 1) return;
      if ((primary.editable.text ?? "").length >= DESIGN_PAGE_LIMITS.longText) return;
      if (text === primary.editable.text) return;
      void runLatest({ type: "set-element-text", selector: selectorOf(primary), text });
      await commitElements([{ selection: primary, text }]);
    },
    [commitElements, runLatest],
  );
  const commitStyle = useCallback(
    async (property: DesignStyleProperty, value: string) => {
      const items = latest.current.selections;
      if (items.length === 0) return;
      previewStyle(property, value);
      await commitElements(
        items.map((selection) => ({
          selection,
          styles: { [DESIGN_STYLE_CSS_NAMES[property]]: value },
        })),
      );
    },
    [commitElements, previewStyle],
  );

  const tweakControls = useMemo(
    () => buildCssVariableTweakControls(pageInfo?.cssVariables ?? []),
    [pageInfo],
  );
  const previewVariable = useCallback(
    (name: string, value: string | number) => {
      const control = tweakControls.find((item) => item.id === name);
      if (control) setVariablePreview(name, formatTweakValue(control, value));
    },
    [setVariablePreview, tweakControls],
  );
  const commitVariableValue = useCallback(
    async (name: string, value: string | number) => {
      const control = tweakControls.find((item) => item.id === name);
      if (!control) return;
      const formatted = formatTweakValue(control, value);
      setVariablePreview(name, formatted);
      // When write-back fails, the writer reverts the preview against the source read this time
      await commitVariable(name, formatted);
    },
    [commitVariable, setVariablePreview, tweakControls],
  );

  const setVariant = useCallback(
    (next: string | null) => {
      setVariantState(next);
      void run({ type: "set-variant", variant: next });
    },
    [run],
  );

  const goToSlide = useCallback(
    (index: number) => {
      if (index < 0 || index >= slide.count) return;
      setSlide((current) => ({ ...current, index }));
      void run({ type: "go-to-slide", index });
    },
    [run, slide.count],
  );

  return {
    toolsVisible,
    mode,
    requestSelectMode,
    stopSelecting,
    pageInfo,
    panelOpen,
    setPanelOpen,
    selections,
    /** The selected elements can all be written back to the source; null means nothing selected or still checking */
    writable,
    sourceUnreadable,
    /** The text is editable in the panel: single selection, source contains only text, not truncated */
    textWritable:
      textWritable && (selections.at(-1)?.editable.text ?? "").length < DESIGN_PAGE_LIMITS.longText,
    commitText,
    canWriteSource: writer.canWrite,
    /** The auto-refresh question: whether this main-HTML change was written by this tab itself (only this tab's writes count) */
    isOwnSourceWrite: isOwnWrite,
    sourceFileName: writer.fileName,
    selectParent,
    previewStyle,
    commitStyle,
    tweakControls,
    variablePreview,
    previewVariable,
    commitVariable: commitVariableValue,
    undo,
    redo,
    variant,
    setVariant,
    slide,
    goToSlide,
  };
}

export type BrowserDesignModeController = ReturnType<typeof useBrowserDesignMode>;

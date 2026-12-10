import type {
  DesignCssVariable,
  DesignInteractionMode,
  DesignPageInfo,
  DesignPageSignals,
  DesignRuntimeCommand,
  DesignRuntimeEvent,
  DesignRuntimeReply,
  DesignSelectedElement,
  DesignSourcePath,
  PageElementRect,
} from "./contract.js";
import type { ElementInspector } from "./elementInspector.js";

// The design runtime injected into the guest page (docs/browser-use/2026-11-03-browser-design-mode-spec.md).
// Like createElementInspector, it executes after `.toString()` serialization, so the function body must be self-contained.
// Page state (selection boxes, previews) is only a projection: the host owns the selection set, style edits, CSS variables and the current scheme, and re-pushes them after a refresh.
// Page -> host: `window.postMessage({ [bridgeKey]: 1, events })`, validated by the built-in browser's pinned guest preload, then
// sendToHost forwards to the host; host -> page: executeJavaScript calls run(command).

export interface DesignRuntimeInstallOptions {
  version: string;
  /** The namespace key on the postMessage envelope; preload only forwards messages carrying this key */
  bridgeKey: string;
  maxCssVariables: number;
}

export function installDesignRuntime(
  options: DesignRuntimeInstallOptions,
  inspector: ElementInspector,
  readSignals: (maxCount: number) => DesignPageSignals,
): DesignRuntimeReply<DesignPageInfo> {
  const stateKey = "__forgeDesignRuntime";
  type RuntimeHandle = {
    version: string;
    run: (command: DesignRuntimeCommand) => DesignRuntimeReply;
  };
  const globals = window as unknown as Record<string, RuntimeHandle | undefined>;
  const existing = globals[stateKey];
  if (existing?.version === options.version) {
    return existing.run({ type: "read-info" }) as DesignRuntimeReply<DesignPageInfo>;
  }
  existing?.run({ type: "dispose" });

  // ---- Page -> host: posted to its own window; the pinned preload receives it in the isolated world and forwards it to the host ----
  const emit = (event: DesignRuntimeEvent) => {
    window.postMessage({ [options.bridgeKey]: 1, events: [event] }, "*");
  };

  // ---- Overlays: placed in a closed shadow root, unreachable by page styles and out of hit testing ----
  const host = document.createElement("div");
  host.setAttribute("data-forge-design-runtime", "");
  Object.assign(host.style, {
    position: "fixed",
    left: "0",
    top: "0",
    width: "0",
    height: "0",
    zIndex: "2147483647",
    pointerEvents: "none",
  } satisfies Partial<CSSStyleDeclaration>);
  const shadow = host.attachShadow({ mode: "closed" });
  const sheet = document.createElement("style");
  sheet.textContent = [
    ".box{position:fixed;box-sizing:border-box;border-radius:4px;pointer-events:none;display:none}",
    ".hover{border:2px solid #2563eb;background:rgba(37,99,235,.10)}",
    ".selected{border:2px solid #7c3aed;background:rgba(124,58,237,.08)}",
    // The index number for multi-select: pinned outside the selection box's top-left corner (inside when it doesn't fit), above every box so later-drawn boxes can't cover it
    ".badge{position:fixed;display:none;z-index:2;min-width:18px;height:18px;padding:0 5px;box-sizing:border-box;",
    "border-radius:4px;background:#7c3aed;color:#fff;font:600 11px/18px -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;",
    "text-align:center;white-space:nowrap;pointer-events:none}",
  ].join("");
  const createBox = (className: string) => {
    const box = document.createElement("div");
    box.className = `box ${className}`;
    shadow.append(box);
    return box;
  };
  shadow.append(sheet);
  const hoverBox = createBox("hover");
  // Selection boxes are added on demand: one box + one number per selected element
  const selectedBoxes: Array<{ box: HTMLElement; badge: HTMLElement }> = [];
  const selectedBox = (index: number) => {
    while (selectedBoxes.length <= index) {
      const badge = document.createElement("div");
      badge.className = "badge";
      shadow.append(badge);
      selectedBoxes.push({ box: createBox("selected"), badge });
    }
    return selectedBoxes[index]!;
  };
  document.documentElement.append(host);

  let mode: DesignInteractionMode = "off";
  let hovered: Element | null = null;
  /** The selection set; the last is the primary selection (the attribute panel shows its values) */
  let selected: Element[] = [];
  const primary = () => selected[selected.length - 1] ?? null;
  // The page's own inline values before being overridden: restored verbatim on undo (including !important), removed only if originally absent (!3450 CR-03)
  const cssVariableOriginals = new Map<string, { value: string; priority: string } | null>();
  let variantStyle: HTMLStyleElement | null = null;
  let activeVariant: string | null = null;
  let currentSlide = 0;
  let layoutFrame = 0;
  // One runtime install per document: a refresh or a return navigation to the same address also swaps in a new token. BFCache restores swap it too:
  // a restored document is the same document and closure, and without a swap the tokens read before and after an async operation would match again (!3450 needs confirmation)
  const newDocumentToken = () =>
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  let documentToken = newDocumentToken();
  const handlePageHide = () => {
    documentToken = newDocumentToken();
  };

  const isOwnNode = (node: EventTarget | null) => node === host;
  const queryOne = (selector: string) => {
    try {
      return document.querySelector(selector);
    } catch {
      return null;
    }
  };

  const placeBox = (box: HTMLElement, element: Element | null) => {
    const rect = element?.isConnected ? element.getBoundingClientRect() : null;
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      box.style.display = "none";
      return;
    }
    Object.assign(box.style, {
      display: "block",
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
  };

  const slides = () => Array.from(document.querySelectorAll("section.slide"));
  const readCurrentSlide = (list: Element[]) => {
    const middle = window.innerHeight / 2;
    const index = list.findIndex((slide) => {
      const rect = slide.getBoundingClientRect();
      return rect.top <= middle && rect.bottom > middle;
    });
    return index >= 0 ? index : currentSlide;
  };

  const visibleRect = (element: Element | null) => {
    const rect = element?.isConnected ? element.getBoundingClientRect() : null;
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    if (
      rect.bottom < 0 ||
      rect.right < 0 ||
      rect.top > window.innerHeight ||
      rect.left > window.innerWidth
    )
      return null;
    return rect;
  };
  const layout = () => {
    layoutFrame = 0;
    placeBox(hoverBox, mode === "off" ? null : hovered);
    const showBoxes = mode === "select";
    selected = selected.filter((element) => element.isConnected);
    for (let index = 0; index < Math.max(selected.length, selectedBoxes.length); index += 1) {
      const { box, badge } = selectedBox(index);
      const element = showBoxes ? (selected[index] ?? null) : null;
      placeBox(box, element);
      const rect = selected.length > 1 ? visibleRect(element) : null;
      badge.style.display = rect ? "block" : "none";
      if (rect) {
        badge.textContent = String(index + 1);
        const outside = rect.top >= 20;
        Object.assign(badge.style, {
          left: `${Math.max(0, rect.left)}px`,
          top: `${outside ? rect.top - 20 : rect.top + 2}px`,
        });
      }
    }
    const list = slides();
    const slideIndex = readCurrentSlide(list);
    if (list.length > 0 && slideIndex !== currentSlide) {
      currentSlide = slideIndex;
      emit({ type: "slide-changed", index: slideIndex, count: list.length });
    }
  };
  const scheduleLayout = () => {
    if (!layoutFrame) layoutFrame = window.requestAnimationFrame(layout);
  };

  // Page background: <html>, <body>, and the outer containers descending from body through only-children, as big as body (design drafts often paint the page base color here).
  // Clicking it selects nothing and hovering draws no box, or clicking any blank area would select the whole page and cover the element being tuned (11-05 UX feedback). Holding Option / Alt still selects it to edit the base color.
  const LAYOUT_TAGS = new Set([
    "DIV",
    "MAIN",
    "SECTION",
    "ARTICLE",
    "ASIDE",
    "HEADER",
    "FOOTER",
    "NAV",
    "FORM",
  ]);
  const isLayoutContainer = (element: Element) =>
    LAYOUT_TAGS.has(element.tagName) &&
    !Array.from(element.childNodes).some(
      (node) => node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim()),
    );
  const backdropChain = (): Element[] => {
    const body = document.body;
    if (!body) return [document.documentElement];
    const chain: Element[] = [document.documentElement, body];
    const bodyRect = body.getBoundingClientRect();
    let node: Element = body;
    while (true) {
      const children = sourceChildren(node);
      if (children.length !== 1) return chain;
      const child = children[0]!;
      // Only passes through layout containers: content like headings, paragraphs, buttons and images, or elements carrying text directly, is what the user wants to select, not background (!3450 CR-03)
      if (!isLayoutContainer(child)) return chain;
      const rect = child.getBoundingClientRect();
      if (
        Math.abs(rect.width - bodyRect.width) > 2 ||
        Math.abs(rect.height - bodyRect.height) > 2
      ) {
        return chain;
      }
      chain.push(child);
      node = child;
    }
  };
  // Stage-style page: artboards with their own base colors sit on the page base color (commonly side-by-side phone drafts), while text directly on the base color stays readable on the dark canvas.
  // In design mode this base color is made transparent in the preview, so artboards sit right on the host canvas instead of "a page base inside the canvas" (11-05 UX feedback).
  // Landing pages where the whole page is one artboard (dark headings right on a light base) don't count and stay as-is. Only the preview changes, never the source.
  const hasOwnBackground = (element: Element) => {
    const style = getComputedStyle(element);
    return (
      style.backgroundImage !== "none" ||
      !/^rgba\(.*,\s*0\)$|^transparent$/u.test(style.backgroundColor)
    );
  };
  const isLightColor = (color: string) => {
    const [r = 0, g = 0, b = 0, a = 1] = (color.match(/[\d.]+/gu) ?? []).map(Number);
    return a === 0 || (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.55;
  };
  const STAGE_SCAN_LIMIT = 3000;
  const findBoards = (): Element[] => {
    const boards: Element[] = [];
    const elements = document.body ? document.body.querySelectorAll("*") : [];
    for (let index = 0; index < elements.length && index < STAGE_SCAN_LIMIT; index += 1) {
      const element = elements[index]!;
      if (isOwnElement(element) || boards.some((board) => board.contains(element))) continue;
      const rect = element.getBoundingClientRect();
      if (
        rect.width >= 160 &&
        rect.height >= 160 &&
        rect.width <= window.innerWidth * 0.7 &&
        hasOwnBackground(element)
      ) {
        boards.push(element);
      }
    }
    return boards;
  };
  // Text outside any artboard must stay readable on the dark canvas (until an artboard or a base-colored element is found walking up from the text's element, it counts as sitting on the page base)
  const textOnBackdropIsLight = (boards: Element[], chain: Element[]) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let count = 0; count < STAGE_SCAN_LIMIT; count += 1) {
      const node = walker.nextNode();
      if (!node) return true;
      const parent = node.parentElement;
      // Unrendered text (display: none notes, <script> source) doesn't count
      if (!parent || !node.textContent?.trim() || parent.getClientRects().length === 0) continue;
      if (boards.some((board) => board.contains(parent))) continue;
      // Walks up to the nearest base-colored element; if that one is in the background chain (about to be made transparent), the text counts as sitting right on the canvas (!3450 CR-01)
      let painted: Element | null = parent;
      while (painted && !chain.includes(painted) && !hasOwnBackground(painted)) {
        painted = painted.parentElement;
      }
      const onBackdrop = !painted || chain.includes(painted);
      if (onBackdrop && !isLightColor(getComputedStyle(parent).color)) return false;
    }
    return true;
  };
  let stageBoards: Element[] = [];
  // The page background in a stage page: html / body / full-size outer containers, plus layout containers wrapping artboards with no base color of their own
  const isPageBackdrop = (element: Element) =>
    backdropChain().includes(element) ||
    (stageBoards.length > 0 &&
      !stageBoards.some((board) => board.contains(element)) &&
      stageBoards.some((board) => element.contains(board)) &&
      !hasOwnBackground(element));
  // Judge by the page's original base color: first remove the transparent style we injected, or the next pass mistakes the previous result for the page's own look (!3450 CR-01)
  const stageBackdrop = (): Element[] | null => {
    stageStyle.remove();
    const chain = backdropChain();
    const boards = findBoards().filter((board) => !chain.includes(board));
    // Scrolling content (beyond the viewport) disqualifies a stage page: with the base transparent the viewport edge is invisible and an overflowing artboard looks cut off out of nowhere (11-05 on-device)
    const root = document.documentElement;
    const fitsViewport =
      root.scrollHeight <= window.innerHeight + 1 && root.scrollWidth <= window.innerWidth + 1;
    stageBoards =
      fitsViewport && boards.length > 0 && textOnBackdropIsLight(boards, chain) ? boards : [];
    return stageBoards.length > 0 ? chain : null;
  };
  const stageStyle = document.createElement("style");
  stageStyle.setAttribute("data-forge-design-runtime", "");
  const backdropSelector = (element: Element): string => {
    if (element === document.documentElement) return "html";
    if (element === document.body) return "body";
    const parent = element.parentElement!;
    return `${backdropSelector(parent)} > :nth-child(${Array.from(parent.children).indexOf(element) + 1})`;
  };
  let isStage = false;
  const updateStage = () => {
    const chain = stageBackdrop();
    const changed = isStage !== (chain !== null);
    isStage = chain !== null;
    stageStyle.textContent = chain
      ? `${chain.map(backdropSelector).join(",")}{background:transparent!important;box-shadow:none!important}`
      : "";
    if (isStage && !stageStyle.isConnected)
      (document.head ?? document.documentElement).append(stageStyle);
    if (!isStage) stageStyle.remove();
    return changed;
  };
  // Crossing the threshold after resize: tells the host to sync the frame and webview base color (appearance only; a forged page can't write source, !3450 CR-02)
  const handleStageResize = () => {
    if (updateStage()) emit({ type: "stage-changed", stageBackdrop: isStage });
  };
  const handleMouseMove = (event: MouseEvent) => {
    if (mode === "off" || isOwnNode(event.target) || !(event.target instanceof Element)) return;
    hovered = !event.altKey && isPageBackdrop(event.target) ? null : event.target;
    scheduleLayout();
  };
  // Clicking text or an icon inside a button / link selects the button itself (a designer means the button)
  const meaningfulTarget = (target: Element) =>
    target.closest("button,a,[role=button],label,summary") ?? target;
  const isOwnElement = (element: Element) => element.hasAttribute("data-forge-design-runtime");
  const sourceChildren = (parent: Element) =>
    Array.from(parent.children).filter((child) => !isOwnElement(child));
  // The element's position in source: per level from <html> down, the tag, the index and the sibling count (the runtime's own nodes excluded).
  // When <html> is unreachable (elements inside shadow DOM), emit one impossible level so the host's write-back naturally finds nothing.
  const sourcePath = (element: Element): DesignSourcePath => {
    const steps: DesignSourcePath["steps"] = [];
    let node: Element = element;
    while (node !== document.documentElement) {
      const parent = node.parentElement;
      if (!parent) {
        steps.unshift({ tag: "#detached", index: -1, siblings: -1 });
        break;
      }
      const children = sourceChildren(parent);
      steps.unshift({
        tag: node.tagName.toLowerCase(),
        index: children.indexOf(node),
        siblings: children.length,
      });
      node = parent;
    }
    return { steps, id: element.getAttribute("id"), className: element.getAttribute("class") };
  };
  const describe = (element: Element): DesignSelectedElement => {
    const rect = element.getBoundingClientRect();
    return {
      element: inspector.collectElement(element),
      editable: inspector.readEditableValues(element),
      kind: inspector.classifyElement(element),
      source: sourcePath(element),
      size: { width: Math.round(rect.width), height: Math.round(rect.height) },
      styleAttribute: element.getAttribute("style"),
    };
  };
  const reportSelection = () => {
    emit({ type: "selection-changed", selections: selected.map(describe) });
    scheduleLayout();
  };
  const setSelected = (next: Element[]) => {
    selected = next;
    reportSelection();
  };
  const handleClick = (event: MouseEvent) => {
    if (mode === "off" || !(event.target instanceof Element) || isOwnNode(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    const target = meaningfulTarget(event.target);
    // Clicking the page background changes nothing: it is neither selected nor does it clear the selection (clearing would also drop the element reference being described in the input box)
    if (!event.altKey && isPageBackdrop(target)) return;
    // Shift + click: add to / remove from the selection (like Figma); a plain click replaces the selection
    if (event.shiftKey) {
      setSelected(
        selected.includes(target)
          ? selected.filter((element) => element !== target)
          : [...selected, target],
      );
      return;
    }
    // Re-report even when already the sole selection: once a reference went out with a message, clicking the same element again must re-reference it into the input box (the host reconciles, no duplicates)
    setSelected([target]);
  };
  // Prevent the browser from starting text selection on mousedown during picking: Shift + click multi-select would otherwise select the whole text span between two clicks (11-05 feedback)
  const handleMouseDown = (event: MouseEvent) => {
    if (mode === "off" || !(event.target instanceof Element) || isOwnNode(event.target)) return;
    event.preventDefault();
  };
  // Bugfix (!3450 CR-01): the page can forge messages to the host, so nothing on the page side may trigger a write-back anymore
  // (the old double-click to edit text / drag-dot to edit spacing / in-page Cmd+Z all moved to the host side: panel fields, main's trusted keyboard events).
  const handleKeyDown = (event: KeyboardEvent) => {
    if (mode === "off" || event.key !== "Escape") return;
    event.preventDefault();
    setMode("off");
    emit({ type: "mode-changed", mode: "off" });
  };
  const setMode = (next: DesignInteractionMode) => {
    mode = next;
    document.documentElement.style.cursor = next === "off" ? "" : "crosshair";
    if (next === "off") hovered = null;
    scheduleLayout();
  };

  const setElementStyle = (selector: string, style: string | null) => {
    const element = queryOne(selector);
    if (!(element instanceof HTMLElement)) return false;
    if (style === null || style === "") element.removeAttribute("style");
    else element.setAttribute("style", style);
    scheduleLayout();
    return true;
  };
  const setElementProperties = (selector: string, styles: Record<string, string>) => {
    const element = queryOne(selector);
    if (!(element instanceof HTMLElement)) return false;
    // The preview also keeps the original !important, consistent with the written-back source (!3450 CR-01): if the property itself or a related shorthand / longhand carries !important, set it as important (SG-01)
    // Same list as sourceEdit's RELATED_STYLE_PROPERTIES; injected here with the runtime toString, cannot import
    const related: Record<string, readonly string[]> = {
      "background-color": ["background"],
      "font-size": ["font"],
      "font-weight": ["font"],
      padding: ["padding-top", "padding-right", "padding-bottom", "padding-left"],
      "border-radius": [
        "border-top-left-radius",
        "border-top-right-radius",
        "border-bottom-right-radius",
        "border-bottom-left-radius",
      ],
    };
    for (const [property, value] of Object.entries(styles)) {
      const important = [property, ...(related[property] ?? [])].some(
        (name) => element.style.getPropertyPriority(name) === "important",
      );
      element.style.setProperty(property, value, important ? "important" : "");
    }
    scheduleLayout();
    return true;
  };
  const setElementText = (selector: string, text: string) => {
    const element = queryOne(selector);
    if (!(element instanceof HTMLElement)) return false;
    if (element.textContent !== text) element.textContent = text;
    scheduleLayout();
    return true;
  };

  const readCssVariables = (names: readonly string[]): DesignCssVariable[] => {
    const computed = window.getComputedStyle(document.documentElement);
    return names.map((name) => ({ name, value: computed.getPropertyValue(name).trim() }));
  };
  const setCssVariables = (values: Record<string, string>) => {
    const rootStyle = document.documentElement.style;
    for (const [name, original] of cssVariableOriginals) {
      if (name in values) continue;
      if (original) rootStyle.setProperty(name, original.value, original.priority);
      else rootStyle.removeProperty(name);
      cssVariableOriginals.delete(name);
    }
    for (const [name, value] of Object.entries(values)) {
      if (!name.startsWith("--")) continue;
      if (!cssVariableOriginals.has(name)) {
        const existing = rootStyle.getPropertyValue(name);
        cssVariableOriginals.set(
          name,
          existing ? { value: existing, priority: rootStyle.getPropertyPriority(name) } : null,
        );
      }
      // When the original value carries !important the preview must carry it too, or it can't override it
      rootStyle.setProperty(name, value, cssVariableOriginals.get(name)?.priority ?? "");
    }
    scheduleLayout();
  };

  const setVariant = (variant: string | null) => {
    variantStyle?.remove();
    variantStyle = null;
    activeVariant = variant;
    if (variant === null) {
      document.documentElement.removeAttribute("data-forge-active-variant");
    } else {
      variantStyle = document.createElement("style");
      variantStyle.setAttribute("data-forge-design-runtime", "variant");
      variantStyle.textContent = `body [data-variant]:not([data-variant="${CSS.escape(variant)}"]){display:none !important}`;
      document.head.append(variantStyle);
      document.documentElement.setAttribute("data-forge-active-variant", variant);
    }
    scheduleLayout();
  };

  const readInfo = (): DesignPageInfo => {
    const list = slides();
    currentSlide = readCurrentSlide(list);
    const signals = readSignals(options.maxCssVariables);
    return {
      pageUrl: location.href,
      pageTitle: document.title,
      isDesignDocument: signals.isDesignDocument,
      variants: signals.variants,
      activeVariant,
      slideCount: list.length,
      currentSlide,
      cssVariables: readCssVariables(signals.cssVariableNames),
      stageBackdrop: (updateStage(), isStage),
    };
  };

  const locateForCapture = (selector: string): PageElementRect | null => {
    const element = queryOne(selector);
    if (!element) return null;
    element.scrollIntoView({ block: "nearest", inline: "nearest" });
    host.style.display = "none";
    const box = element.getBoundingClientRect();
    // Block text elements like headings and paragraphs fill the whole row while the text sits on one side: crop the range the text actually occupies (with a little padding),
    // or the screenshot is mostly blank and the input box's center-cropped thumbnail looks like a white image
    if (inspector.isTextEditable(element)) {
      const range = document.createRange();
      range.selectNodeContents(element);
      const text = range.getBoundingClientRect();
      if (text.width > 0 && text.height > 0 && text.width < box.width * 0.8) {
        const pad = 8;
        const left = Math.max(box.left, text.left - pad);
        const top = Math.max(box.top, text.top - pad);
        const right = Math.min(box.right, text.right + pad);
        const bottom = Math.min(box.bottom, text.bottom + pad);
        return { x: left, y: top, width: right - left, height: bottom - top };
      }
    }
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  };

  const observer = new MutationObserver(scheduleLayout);
  const dispose = () => {
    setMode("off");
    setCssVariables({});
    setVariant(null);
    observer.disconnect();
    stageStyle.remove();
    window.removeEventListener("resize", handleStageResize);
    if (layoutFrame) window.cancelAnimationFrame(layoutFrame);
    document.removeEventListener("mousemove", handleMouseMove, true);
    document.removeEventListener("click", handleClick, true);
    document.removeEventListener("mousedown", handleMouseDown, true);
    document.removeEventListener("keydown", handleKeyDown, true);
    window.removeEventListener("scroll", scheduleLayout, true);
    window.removeEventListener("resize", scheduleLayout);
    window.removeEventListener("pagehide", handlePageHide);
    document.documentElement.style.cursor = "";
    host.remove();
    delete globals[stateKey];
  };

  const run = (command: DesignRuntimeCommand): DesignRuntimeReply => {
    switch (command.type) {
      case "set-mode":
        setMode(command.mode);
        return { ok: true, result: null };
      case "set-selection": {
        const elements = command.selectors
          .map(queryOne)
          .filter((element): element is Element => element !== null);
        setSelected(elements);
        return { ok: true, result: null };
      }
      case "set-element-style":
        return { ok: true, result: setElementStyle(command.selector, command.style) };
      case "set-element-properties":
        return { ok: true, result: setElementProperties(command.selector, command.styles) };
      case "set-element-text":
        return { ok: true, result: setElementText(command.selector, command.text) };
      case "select-parent": {
        const current = primary();
        const parent = current?.parentElement;
        if (!current || !parent || parent === document.documentElement || current === document.body)
          return { ok: true, result: false };
        setSelected([...selected.slice(0, -1).filter((element) => element !== parent), parent]);
        return { ok: true, result: true };
      }
      case "set-css-variables":
        setCssVariables(command.values);
        return { ok: true, result: null };
      case "set-variant":
        setVariant(command.variant);
        return { ok: true, result: null };
      case "go-to-slide": {
        const target = slides()[command.index];
        target?.scrollIntoView({ block: "start" });
        return { ok: true, result: Boolean(target) };
      }
      case "locate-for-capture":
        return { ok: true, result: locateForCapture(command.selector) };
      case "end-capture":
        host.style.display = "";
        scheduleLayout();
        return { ok: true, result: null };
      case "read-info":
        return { ok: true, result: readInfo() };
      case "read-document-token":
        return { ok: true, result: documentToken };
      case "dispose":
        dispose();
        return { ok: true, result: null };
      default:
        return { ok: false, reason: "invalid" };
    }
  };

  document.addEventListener("mousemove", handleMouseMove, true);
  document.addEventListener("click", handleClick, true);
  document.addEventListener("mousedown", handleMouseDown, true);
  document.addEventListener("keydown", handleKeyDown, true);
  window.addEventListener("scroll", scheduleLayout, { capture: true, passive: true });
  window.addEventListener("resize", scheduleLayout);
  window.addEventListener("resize", handleStageResize);
  window.addEventListener("pagehide", handlePageHide);
  observer.observe(document.documentElement, {
    attributes: true,
    characterData: true,
    childList: true,
    subtree: true,
  });
  globals[stateKey] = { version: options.version, run };
  return { ok: true, result: readInfo() };
}

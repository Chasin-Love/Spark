/**
 * v138: hit-area diagnostic for the sidebar "..." button. Press Ctrl+Alt+Shift+H.
 * It replays every element's app-region (drag / no-drag) in document order, the way Chromium
 * combines them (drag = union, no-drag = difference, later elements win), and prints what the
 * window would treat the "..." button as. This is a PREDICTION of that rule, not a measurement
 * of what Windows really does.
 */
export type RegionKind = "drag" | "no-drag";
export interface RegionEntry {
  region: RegionKind;
  left: number;
  top: number;
  right: number;
  bottom: number;
  label: string;
}

/** Final region at a point after replaying entries in order, plus every entry that covers it. */
export function predictRegionAt(
  entries: readonly RegionEntry[],
  x: number,
  y: number,
): { final: RegionKind | "none"; covering: RegionEntry[] } {
  let final: RegionKind | "none" = "none";
  const covering: RegionEntry[] = [];
  for (const e of entries) {
    if (x >= e.left && x < e.right && y >= e.top && y < e.bottom) {
      final = e.region;
      covering.push(e);
    }
  }
  return { final, covering };
}

/** ASCII map: D = predicted drag (clicks swallowed), . = no-drag, - = no region. */
export function renderRegionMap(
  entries: readonly RegionEntry[],
  left: number,
  top: number,
  right: number,
  bottom: number,
  step: number,
): string {
  const rows: string[] = [];
  for (let y = top; y < bottom; y += step) {
    let row = "";
    for (let x = left; x < right; x += step) {
      const f = predictRegionAt(entries, x, y).final;
      row += f === "drag" ? "D" : f === "no-drag" ? "." : "-";
    }
    rows.push(row);
  }
  return rows.join("\n");
}

function describe(el: Element): string {
  const tid = el.getAttribute("data-testid");
  const cls = (el.getAttribute("class") ?? "").replace(/\s+/g, " ").slice(0, 70);
  return `${el.tagName.toLowerCase()}${tid ? `[${tid}]` : ""}${el.id ? `#${el.id}` : ""} .${cls}`;
}

export function collectRegionEntries(doc: Document): RegionEntry[] {
  const out: RegionEntry[] = [];
  const all = doc.querySelectorAll("*");
  for (let i = 0; i < all.length; i++) {
    const el = all[i]!;
    const cs = doc.defaultView!.getComputedStyle(el);
    const raw = (cs.getPropertyValue("-webkit-app-region") || cs.getPropertyValue("app-region")).trim();
    if (raw !== "drag" && raw !== "no-drag") continue;
    if (cs.display === "none") continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    out.push({ region: raw, left: r.left, top: r.top, right: r.right, bottom: r.bottom, label: describe(el) });
  }
  return out;
}

export function buildDiagnosticReport(doc: Document, deliveryId: string): string {
  const lines: string[] = [];
  lines.push(`SPARK HIT DIAGNOSTIC (${deliveryId}). PREDICTION of Chromium's drag-region rule, not a measurement.`);
  lines.push(`Window ${doc.defaultView!.innerWidth}x${doc.defaultView!.innerHeight}, devicePixelRatio ${doc.defaultView!.devicePixelRatio}`);
  const buttons = Array.from(doc.querySelectorAll('[data-testid="sidebar-workspace-menu"]'));
  if (buttons.length === 0) {
    lines.push('The "..." button (sidebar-workspace-menu) is not in the page at all.');
    return lines.join("\n");
  }
  const win = doc.defaultView!;
  const onScreen = (el: Element) => {
    const b = el.getBoundingClientRect();
    return b.left >= 0 && b.top >= 0 && b.right <= win.innerWidth && b.bottom <= win.innerHeight && b.width > 0;
  };
  const visible = buttons.find(onScreen);
  const btn = visible ?? buttons[0]!;
  const entries = collectRegionEntries(doc);
  const r = btn.getBoundingClientRect();
  lines.push(`Position check: ${buttons.length} "..." button(s) in the page; ON SCREEN: ${visible ? "YES" : "NO"}`);
  if (!visible) {
    lines.push(
      `!! The button is outside the window (x ${r.left.toFixed(1)} to ${r.right.toFixed(1)}): the sidebar is hidden (auto-hide), so this report is about a hidden button. Move the mouse to the left edge so the sidebar slides out, keep the mouse on it, and press Ctrl+Alt+Shift+H again.`,
    );
  }
  lines.push(`"..." button box: x ${r.left.toFixed(1)}-${r.right.toFixed(1)}, y ${r.top.toFixed(1)}-${r.bottom.toFixed(1)}`);
  const cx = (r.left + r.right) / 2;
  const cy = (r.top + r.bottom) / 2;
  const points: Array<[string, number, number]> = [
    ["centre (the dots)", cx, cy],
    ["left edge", r.left + 1.5, cy],
    ["right edge", r.right - 1.5, cy],
    ["top edge", cx, r.top + 1.5],
    ["bottom edge", cx, r.bottom - 1.5],
    ["just above button", cx, r.top - 4],
    ["just below button", cx, r.bottom + 4],
  ];
  for (const [name, x, y] of points) {
    const p = predictRegionAt(entries, x, y);
    lines.push(`- ${name}: predicted ${p.final === "drag" ? "DRAG (click swallowed)" : p.final === "no-drag" ? "no-drag (click works)" : "no region"}`);
    const last = p.covering[p.covering.length - 1];
    if (last) lines.push(`    decided by: ${last.region} ${last.label}`);
  }
  const c = predictRegionAt(entries, cx, cy);
  lines.push("Every region element covering the dots, in document order (the last one wins):");
  for (const e of c.covering) lines.push(`  ${e.region.padEnd(7)} ${e.label}  box ${e.left.toFixed(0)},${e.top.toFixed(0)} to ${e.right.toFixed(0)},${e.bottom.toFixed(0)}`);
  lines.push(`Map around the button (each character = 2px, D = drag, . = no-drag, - = none):`);
  lines.push(renderRegionMap(entries, Math.floor(r.left - 12), Math.floor(r.top - 12), Math.ceil(r.right + 12), Math.ceil(r.bottom + 12), 2));
  const top = doc.elementsFromPoint(cx, cy).slice(0, 4).map(describe);
  lines.push("Top elements at the dots by pointer hit-test (outermost first):");
  for (const t of top) lines.push(`  ${t}`);
  return lines.join("\n");
}

export interface ProbeCounts { top: number; middle: number; bottom: number; clicks: number }

/** Which third of the button a pointer y falls in, or null when outside the box (6px slack). */
export function probeBand(rect: { left: number; right: number; top: number; bottom: number }, x: number, y: number): "top" | "middle" | "bottom" | null {
  if (x < rect.left - 6 || x > rect.right + 6 || y < rect.top - 6 || y > rect.bottom + 6) return null;
  const h = rect.bottom - rect.top;
  if (y < rect.top + h / 3) return "top";
  if (y < rect.top + (2 * h) / 3) return "middle";
  return "bottom";
}

export function startClickProbe(doc: Document, btn: Element, ms: number, onDone: (c: ProbeCounts) => void, onTick: (c: ProbeCounts) => void): void {
  const counts: ProbeCounts = { top: 0, middle: 0, bottom: 0, clicks: 0 };
  const rect = btn.getBoundingClientRect();
  const move = (e: PointerEvent | MouseEvent) => {
    const band = probeBand(rect, e.clientX, e.clientY);
    if (band) counts[band]++;
    onTick(counts);
  };
  const click = (e: MouseEvent) => {
    if (probeBand(rect, e.clientX, e.clientY)) counts.clicks++;
    onTick(counts);
  };
  doc.addEventListener("pointermove", move, true);
  doc.addEventListener("click", click, true);
  setTimeout(() => {
    doc.removeEventListener("pointermove", move, true);
    doc.removeEventListener("click", click, true);
    onDone(counts);
  }, ms);
}

export function isDiagnosticShortcut(e: Pick<KeyboardEvent, "ctrlKey" | "altKey" | "shiftKey" | "key" | "code">): boolean {
  return e.ctrlKey && e.altKey && e.shiftKey && (e.code === "KeyH" || e.key.toLowerCase() === "h");
}

function show(doc: Document, text: string): void {
  doc.getElementById("spark-hit-diagnostic")?.remove();
  const box = doc.createElement("div");
  box.id = "spark-hit-diagnostic";
  box.style.cssText =
    "position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:2147483647;max-width:min(760px,94vw);max-height:80vh;overflow:auto;background:#111;color:#e8ffe8;border:2px solid #3f3;border-radius:8px;padding:10px 12px;font:12px/1.35 Consolas,monospace;white-space:pre;box-shadow:0 6px 30px #000a;app-region:no-drag;-webkit-app-region:no-drag";
  const head = doc.createElement("div");
  head.style.cssText = "font:bold 13px system-ui;margin-bottom:6px;white-space:normal";
  head.textContent = "Spark hit diagnostic RAN. Report copied to the clipboard: paste it into the chat. (A prediction, not a measurement.)";
  const close = doc.createElement("button");
  close.textContent = "Close";
  close.style.cssText = "margin:0 0 8px 0;padding:2px 10px;cursor:pointer";
  close.onclick = () => box.remove();
  const pre = doc.createElement("div");
  pre.textContent = text;
  box.append(head, close, pre);
  doc.body.appendChild(box);
}

export function installSparkHitDiagnostic(deliveryId: string, doc: Document = document): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (!isDiagnosticShortcut(e)) return;
    e.preventDefault();
    let text: string;
    try {
      text = buildDiagnosticReport(doc, deliveryId);
    } catch (err) {
      text = `Diagnostic failed: ${String(err)}`;
    }
    const copy = (t: string) => {
      try {
        void doc.defaultView?.navigator.clipboard?.writeText(t);
      } catch {
        // on-screen text is still there to copy by hand
      }
    };
    copy(text);
    show(doc, text);
    const btn = Array.from(doc.querySelectorAll('[data-testid="sidebar-workspace-menu"]')).find((el) => {
      const b = el.getBoundingClientRect();
      return b.left >= 0 && b.width > 0;
    });
    if (btn) {
      const live = doc.createElement("div");
      live.style.cssText = "margin-top:8px;color:#ff9;white-space:normal";
      live.textContent = "CLICK PROBE running for 12 s: slowly move the mouse over the dots from the very top of the button to the bottom, and click it once.";
      doc.getElementById("spark-hit-diagnostic")?.appendChild(live);
      const line = (c: ProbeCounts) => `mouse events seen on the button: top third ${c.top}, middle third ${c.middle}, bottom third ${c.bottom}, clicks ${c.clicks}`;
      startClickProbe(doc, btn, 12000, (c) => {
        const done = `CLICK PROBE result (real events the page received): ${line(c)}. A third with 0 means the page never got the mouse there.`;
        live.textContent = done;
        copy(`${text}\n${done}`);
      }, (c) => { live.textContent = `CLICK PROBE running: ${line(c)}`; });
    }
  };
  doc.addEventListener("keydown", onKey, true);
  return () => doc.removeEventListener("keydown", onKey, true);
}

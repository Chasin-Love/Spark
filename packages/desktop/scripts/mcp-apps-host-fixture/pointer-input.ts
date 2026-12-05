import assert from "node:assert/strict";
import type { BrowserWindow, WebContents } from "electron";
import { evaluateGuest } from "./guest-evaluation.js";

/** Send mouse events from host coordinates, to avoid injecting clicks directly into the guest and bypassing the transparent layer's hit testing. */
export async function clickHostPoint(win: BrowserWindow, point: { x: number; y: number }) {
  win.webContents.debugger.attach("1.3");
  try {
    for (const type of ["mousePressed", "mouseReleased"])
      await win.webContents.debugger.sendCommand("Input.dispatchMouseEvent", {
        type,
        ...point,
        button: "left",
        clickCount: 1,
      });
    await win.webContents.executeJavaScript(
      "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
    );
  } finally {
    win.webContents.debugger.detach();
  }
}

export async function checkPagePointerInput(win: BrowserWindow, guest: WebContents) {
  // Handshake completion does not mean the first frame has been composited; only after the capability ruling does the guest move from the background into the display position.
  // First wait for layout to enter painting, then send host-coordinate events, to avoid the first click still hitting the old composited region.
  await win.webContents.executeJavaScript(
    "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
  );
  const page = (code: string) => evaluateGuest(guest, code);
  const before = Number(await page("document.querySelector('#counter').textContent"));
  for (const selector of ["#counter", "#input"]) {
    const local = await page(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return {x: r.x + r.width / 2, y: r.y + r.height / 2};
    })()`);
    const point = await win.webContents.executeJavaScript(`(() => {
      const view = document.querySelector('webview');
      const r = view.getBoundingClientRect();
      const x = Math.round(r.x + ${local.x}), y = Math.round(r.y + ${local.y});
      return {x, y, hit: document.elementFromPoint(x, y)?.tagName};
    })()`);
    assert.equal(point.hit, "WEBVIEW", JSON.stringify(point));
    await clickHostPoint(win, { x: point.x, y: point.y });
  }
  assert.equal(await page("document.querySelector('#counter').textContent"), String(before + 1));
  assert.equal(await page("document.activeElement.id"), "input");
  const input = await page(`(() => {
    const node = document.querySelector('#input');
    return {value: node.value, start: node.selectionStart, end: node.selectionEnd};
  })()`);
  win.webContents.debugger.attach("1.3");
  try {
    await win.webContents.debugger.sendCommand("Input.insertText", { text: "pointer-input" });
  } finally {
    win.webContents.debugger.detach();
  }
  assert.equal(
    await page("document.querySelector('#input').value"),
    input.value.slice(0, input.start) + "pointer-input" + input.value.slice(input.end),
    JSON.stringify(input),
  );
}

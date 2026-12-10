/** Responsive assertions use the renderer viewport; not limited by the desktop minimum window or the host screen's available height. */
export async function setRendererViewport(width: number, height: number) {
  await sendViewportCommand("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await browser.waitUntil(
    () =>
      browser.execute((w, h) => window.innerWidth === w && window.innerHeight === h, width, height),
    { timeout: 10000, timeoutMsg: `renderer viewport 没有应用 ${width}x${height}` },
  );
}

export async function clearRendererViewport() {
  await sendViewportCommand("Emulation.clearDeviceMetricsOverride", {});
}

async function sendViewportCommand(method: string, params: Record<string, unknown>) {
  const url = await browser.getUrl();
  const sent = await browser.electron.execute(
    async (electron, targetUrl, command, args) => {
      const target = electron.BrowserWindow.getAllWindows().find(
        (window) => !window.isDestroyed() && window.webContents.getURL() === targetUrl,
      );
      if (!target) return false;
      // macOS limits the BrowserWindow height to the screen; CSS overrides must not fake it with the window size.
      const debuggerApi = target.webContents.debugger;
      if (!debuggerApi.isAttached()) debuggerApi.attach("1.3");
      await debuggerApi.sendCommand(command, args);
      return true;
    },
    url,
    method,
    params,
  );
  if (!sent) throw new Error(`没有找到 viewport 所属窗口: ${url}`);
}

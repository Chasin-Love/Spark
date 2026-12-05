export function buildTerminalProbeCommand(label: string, target: "local" | "linux-ssh"): string {
  // The local terminal may be PowerShell, so printf/$$ cannot be relied on; the remote Linux side does not require Node installed.
  // The marker is split in the input and printed after the cwd, so input echo or a stale cwd cannot complete the wait early.
  if (target === "local") {
    return `node -e "console.log('PTY_OWNER='+process.ppid);console.log(process.cwd());console.log('E2E_'+'MRO04_${label}')"`;
  }
  return `printf 'PTY_OWNER=%s\\n' "$$"; pwd; printf 'E2E_%s\\n' 'MRO04_${label}'`;
}

export async function findTerminalScrollbackMarker(root: HTMLElement, marker: string) {
  const viewport = root.querySelector<HTMLElement>(".xterm-viewport");
  const rows = root.querySelector<HTMLElement>(".xterm-rows");
  if (!viewport || !rows || !viewport.clientHeight)
    throw new Error("Terminal viewport unavailable");

  const initialScrollTop = viewport.scrollTop;
  const maxScrollTop = viewport.scrollHeight - viewport.clientHeight;
  const step = Math.max(1, Math.floor(viewport.clientHeight / 2));
  let inspected = 1;
  if (rows.textContent?.includes(marker)) {
    return { foundAt: initialScrollTop, initialScrollTop, maxScrollTop, inspected };
  }

  // The xterm DOM only contains currently visible rows. Read the scroll region with overlap, so a marker crossing a visible-area boundary is not missed.
  try {
    for (let offset = 0; ; offset = Math.min(maxScrollTop, offset + step)) {
      viewport.scrollTop = offset;
      // The scroll event triggers an xterm refresh; wait for the scroll event and the next frame's row rendering to finish.
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      inspected += 1;
      if (rows.textContent?.includes(marker)) {
        return { foundAt: viewport.scrollTop, initialScrollTop, maxScrollTop, inspected };
      }
      if (offset >= maxScrollTop) break;
    }
    return { foundAt: null, initialScrollTop, maxScrollTop, inspected };
  } finally {
    viewport.scrollTop = initialScrollTop;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  }
}

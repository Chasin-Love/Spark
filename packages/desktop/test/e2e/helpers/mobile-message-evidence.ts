/** The two ends reconcile by actual user rows; whole-page body text cannot be counted (the title/sidebar may also show the same prompt). */
export function readV4UserMessagesInBrowser(
  paneTestId: string,
): Array<{ id: string; text: string }> {
  const pane = document.querySelector<HTMLElement>(`[data-testid="${paneTestId}"]`);
  return Array.from(pane?.querySelectorAll<HTMLElement>("[data-row-id]") ?? [])
    .filter((row) => row.getClientRects().length > 0 && row.classList.contains("group/user-row"))
    .map((row) => ({
      id: row.getAttribute("data-row-id") ?? "",
      text: row.innerText.replace(/\u00a0/gu, " ").trim(),
    }));
}

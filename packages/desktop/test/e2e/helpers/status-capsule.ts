/** The old unified panel is removed; the overlay lives in a Portal, so it cannot be found inside the pane subtree. */
export async function openStatusCapsule(
  kind: "goal" | "todo" | "git" | "activity",
  timeout = 30000,
  paneId = "workspace-main",
): Promise<void> {
  const trigger = $(`[data-testid="v4-session-pane-${paneId}"] [data-status-capsule="${kind}"]`);
  await trigger.waitForDisplayed({ timeout });
  if ((await trigger.getAttribute("data-state")) !== "open") await trigger.click();
  await $(`[data-status-capsule-content="${kind}"]`).waitForDisplayed({ timeout });
}

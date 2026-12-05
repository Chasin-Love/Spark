/**
 * Landing-point decision for clicks on an html artifact.
 *
 * An html artifact pill means "let me see this page", not "let me see this page's metadata card, then click
 * once more on the card to see the page". So wherever the embedded browser **can** be opened directly, it is opened directly, and the artifact tab becomes the fallback.
 * The criteria share a source with `shouldOpenAssistantHtmlInBrowser` (lib/assistantPreviewCards.ts):
 *
 * - `text/html` strictly equal, the same criterion as the gate that draws the html card in `WorkflowArtifactBody`.
 *   Widening to `text/html; charset=utf-8` would make the criteria for "open directly" and "whether the card has that button" diverge.
 * - Without an embedded browser (Web / mobile remote control), `handleOpenBrowserUrl` can only `window.open`,
 *   and `file://` cannot be opened there, so it can only fall back to the artifact tab.
 * - The `sourcePath` of a remote workspace (SSH / WSL / Docker) and of mobile remote control does not exist on this machine, same as `canRevealArtifactInWorkspace`.
 *
 * When `contentType` is absent (old CLI, cold restore, or a surface that carries no summary to begin with), always fall back to the artifact tab: if it cannot be
 * determined, take the original route, and never guess.
 */
export function shouldOpenWorkflowArtifactInBrowser(params: {
  contentType?: string;
  supportsEmbeddedBrowser: boolean;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}): boolean {
  return (
    params.contentType === "text/html" &&
    params.supportsEmbeddedBrowser &&
    !params.workspaceIdentity?.trim() &&
    !params.remoteSessionId
  );
}

import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { webContents, type BrowserWindow } from "electron";
import { getGenUiOutputDirectory } from "@spark/shared/node";
import type { IGenUiService } from "@spark/services";

export async function prepareOutputFiles(root: string) {
  // Regression: for a workspace such as Home that contains the app data directory, the fixed Gen UI output must still be readable.
  const workspacePath = root;
  const outputRoot = join(root, "user-data", "visualizations");
  const directory = getGenUiOutputDirectory(outputRoot, {
    workspacePath,
    workspaceIdentity: "ssh:fixture:/workspace",
    sessionId: "fixture",
  });
  await mkdir(directory, { recursive: true });
  const path = join(directory, "demo.html");
  await copyFile(join(root, "demo.html"), path);
  // A fork keeps the parent session's HTML path; the second session should read the same file directly, with no need to copy the artifact.
  const paths: Record<string, string> = { fixture: path, "second-task": path };
  const remoteOutputRoot = join(root, "remote-user-data", "visualizations");
  await mkdir(remoteOutputRoot, { recursive: true });
  const remotePath = join(remoteOutputRoot, "demo.html");
  await copyFile(path, remotePath);
  const remotePaths = { fixture: remotePath, "second-task": remotePath };
  return { workspacePath, outputRoot, paths, remoteOutputRoot, remotePaths };
}

export async function checkRemoteOutput(
  win: BrowserWindow,
  desktop: IGenUiService,
  remote: IGenUiService,
  output: Awaited<ReturnType<typeof prepareOutputFiles>>,
  root: string,
  waitHost: (predicate: string) => Promise<unknown>,
) {
  const target = {
    workspacePath: output.workspacePath,
    workspaceIdentity: "ssh:fixture:/workspace",
    sessionId: "fixture",
    path: output.remotePaths.fixture,
  };
  // The directories on the two ends must differ; a local folder fixture for the remote identity must not mask wrong service wiring.
  await assert.rejects(desktop.readDocument(target), /outside the host output directory/);
  await win.loadFile(join(root, "react.html"), { query: { source: "1" } });
  await waitHost("window.showReply");
  await win.webContents.executeJavaScript("window.showReply('complete')");
  await waitHost("document.querySelector('[data-gen-ui-phase=ready]')");
  await checkInheritedOutput(win);
  const guestId = await win.webContents.executeJavaScript(
    "document.querySelector('[data-testid=gen-ui-anchor] webview').getWebContentsId()",
  );
  const frame = webContents
    .fromId(guestId)!
    .mainFrame.frames.find((f) => f.url.includes("/instance/"))!;
  await frame.executeJavaScript(
    "window.zcode.setWidgetState({modelContent:{remote:42},privateContent:{desktop:true}})",
  );
  assert.deepEqual(await desktop.getState(target), {
    modelContent: { remote: 42 },
    privateContent: { desktop: true },
  });
  assert.equal(await remote.getState(target), null);
  await win.webContents.executeJavaScript(
    "window.showReply('hidden'); window.deleteTask('fixture')",
  );
  await waitHost("!document.querySelector('webview')");
  const before = await win.webContents.executeJavaScript("window.inspectReact().reads");
  await win.setContentSize(390, 780);
  await win.webContents.executeJavaScript("window.showMobile()");
  await waitHost(
    "document.querySelector('[role=status]')?.textContent.includes('Open this interactive view in the desktop app')",
  );
  assert.equal(await win.webContents.executeJavaScript("window.inspectReact().reads"), before);
  assert.equal(
    await win.webContents.executeJavaScript("document.querySelectorAll('webview').length"),
    0,
  );
}

export async function checkInheritedOutput(win: BrowserWindow): Promise<void> {
  const guestId = await win.webContents.executeJavaScript(
    "document.querySelector('[data-testid=gen-ui-anchor] webview').getWebContentsId()",
  );
  const frame = webContents
    .fromId(guestId)!
    .mainFrame.frames.find((value) => value.url.includes("/instance/"))!;
  assert.equal(
    await frame.executeJavaScript("document.querySelector('h1').textContent"),
    "Updated heading",
  );
}

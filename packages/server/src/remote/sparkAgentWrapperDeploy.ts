import { writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IRemoteBackend } from "@spark/server/remote/backend.js";
import {
  buildRemoteExecutableReplaceCommand,
  waitForClose,
} from "@spark/server/remote/deployShared.js";
import { buildWriteLiteralFileCommand } from "@spark/server/remote/posixShell.js";

export function isWslBackend(backend: IRemoteBackend): boolean {
  return (backend as { kind?: string }).kind === "wsl";
}

export async function deployRemoteAgentWrapper(params: {
  backend: IRemoteBackend;
  content: string;
  remoteWrapperPath: string;
}): Promise<void> {
  const remoteWrapperTempPath = `${params.remoteWrapperPath}.new`;
  if (isWslBackend(params.backend)) {
    const localTempPath = join(tmpdir(), `zcode-agent-wrapper-${process.pid}-${Date.now()}.sh`);
    try {
      // history: WSLBackend once started via `wsl.exe -- bash -lc <command>`, and the default shell pre-expanded
      // `$HOME`, `$runtime_root`, `$@` in multi-line shell arguments, producing a broken `exec "/node" ...` wrapper,
      // so WSL switched to byte-exact temp-file upload. That root cause was fixed by buildWslArgs switching to `--exec` (R3-ISSUE-024);
      // the upload path is kept for now, to be re-evaluated for merging into SSH's remote shell write path once real-Windows verification closes that issue.
      await writeFile(localTempPath, params.content, "utf8");
      await params.backend.upload(localTempPath, remoteWrapperTempPath);
      const replaceStream = await params.backend.exec(
        buildRemoteExecutableReplaceCommand(remoteWrapperTempPath, params.remoteWrapperPath),
      );
      await waitForClose(replaceStream);
    } finally {
      await rm(localTempPath, { force: true });
    }
    return;
  }

  const stream = await params.backend.exec(
    [
      buildWriteLiteralFileCommand(remoteWrapperTempPath, params.content),
      buildRemoteExecutableReplaceCommand(remoteWrapperTempPath, params.remoteWrapperPath),
    ].join(" && "),
  );
  await waitForClose(stream);
}

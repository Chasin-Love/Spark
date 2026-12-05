import { SPARK_AGENT_PROVIDER } from "@spark/shared";
import type { IRemoteBackend } from "@spark/server/remote/backend.js";
import { type DeployLoggers, waitForClose } from "@spark/server/remote/deployShared.js";
import { quotePosixPathArg } from "@spark/server/remote/posixShell.js";

export async function repairLegacyRemoteOfficialPluginDirectoryPermissions(params: {
  backend: IRemoteBackend;
  loggers: DeployLoggers;
  remoteOfficialPluginDir: string;
}): Promise<boolean> {
  // the old version wrote directory mode 0666 when re-tarring packages from Windows, landing after the remote umask
  // as untraversable 0644. On the 3.3.3 -> 3.3.4 upgrade files may be complete yet packages must still be replaced on version change,
  // so the permission repair must bind to the "about to replace packages" deploy path, not the incremental-skip path of a healthy remote.
  // IRemoteBackend.exists only promises to check remote files, and the SSH / Docker implementations use test -f,
  // so directory existence and chmod must be judged inside the same remote shell command.
  params.loggers.logWarn(
    `[zcode-agent-deploy] ${SPARK_AGENT_PROVIDER}: Checking and fixing the old builtin plugin folder permissions ${params.remoteOfficialPluginDir}`,
  );
  const quotedRemoteOfficialPluginDir = quotePosixPathArg(params.remoteOfficialPluginDir);
  const stream = await params.backend.exec(
    `if [ -d ${quotedRemoteOfficialPluginDir} ]; then command chmod -R u+rwX ${quotedRemoteOfficialPluginDir}; fi`,
  );
  try {
    await waitForClose(stream);
    return true;
  } catch (error) {
    // chmod is only a pre-repair for old WSL's bad-permission directories; real deploy success is decided by the later packages replacement.
    // some SSH / Docker mount volumes or ACL environments may refuse chmod while the rm/tar replace path still succeeds.
    params.loggers.logWarn(
      `[zcode-agent-deploy] ${SPARK_AGENT_PROVIDER}: Failed to fix the old builtin plugin folder permissions, continuing to try replacing packages: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return false;
  }
}

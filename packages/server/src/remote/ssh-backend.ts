/* eslint-disable max-lines -- the SSH backend maintains connection, exec, SFTP upload and the fallback progress chain in one place; kept together to avoid splitting-induced remote connection regressions. */
import { Client as SSHClient } from "ssh2";
import type { ConnectConfig } from "ssh2";
import { createReadStream } from "node:fs";
import type { Duplex } from "node:stream";
import { posix } from "node:path";
import { Emitter } from "@spark/rpc";
import { resolveSparkRuntimeEnv } from "@spark/shared";
import type {
  IRemoteBackend,
  RemoteDisconnectEvent,
  RemoteDisconnectReason,
  RemoteEnvironment,
  RemoteUploadOptions,
  StdioStream,
} from "@spark/server/remote/backend.js";
import {
  normalizeRemoteArch,
  normalizeRemotePlatform,
  resolveRemotePlatform,
} from "@spark/server/remote/detectEnv.js";
import {
  createCloseEventController,
  resolveRemoteExitCode,
} from "@spark/server/remote/closeEvent.js";
import {
  buildPosixShellExecCommand,
  quotePosixShellArg,
  resolvePosixHomePath,
} from "@spark/server/remote/posixShell.js";
import {
  buildSSHConnectConfig,
  createKeyboardInteractiveResponder,
  normalizeSSHConnectError,
} from "@spark/server/remote/sshAuth.js";
import {
  createSSHUploadProgressReporter,
  formatSSHUploadError,
  formatSSHUploadLabel,
  readLocalFileSize,
} from "@spark/server/remote/sshUploadProgress.js";

export interface SSHBackendOptions {
  host: string;
  port?: number;
  username: string;
  privateKeyPath?: string;
  privateKey?: string | Buffer;
  privateKeyPassphrase?: string;
  password?: string;
  agent?: string;
}

type SSHUploadFailureKind = "sftp-session" | "sftp-write" | "local-read" | "aborted";

type SSHUploadFailure = Error & {
  uploadFailureKind?: SSHUploadFailureKind;
};

function normalizeUnknownError(error: unknown, fallbackMessage: string): Error {
  if (error instanceof Error) {
    return error;
  }

  if (typeof error === "string" && error.length > 0) {
    return new Error(error);
  }

  return new Error(fallbackMessage);
}

function markSSHUploadFailure(
  error: unknown,
  kind: SSHUploadFailureKind,
  fallbackMessage: string,
): SSHUploadFailure {
  const normalizedError = normalizeUnknownError(error, fallbackMessage) as SSHUploadFailure;
  normalizedError.uploadFailureKind = kind;
  return normalizedError;
}

function shouldLogSSHDebugMessage(message: string): boolean {
  return !/\bCHANNEL_(?:DATA|EXTENDED_DATA|WINDOW_ADJUST)\b/u.test(message);
}

function createUploadAbortError(): Error {
  const error = new Error("Remote upload canceled");
  error.name = "AbortError";
  return error;
}

function throwIfUploadAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw createUploadAbortError();
}

export class SSHBackend implements IRemoteBackend {
  private client: SSHClient;
  private connected = false;
  private readonly config: ConnectConfig;
  private homeDirPromise: Promise<string> | null = null;
  private execUploadOnly = false;
  private disposed = false;
  private hasEverConnected = false;
  private disconnectReported = false;
  /** a keyboard-interactive prompt in this connection attempt explicitly asked for a one-time code; reset before every connect, used only to classify auth failures. */
  private additionalVerificationPrompted = false;
  /** failure exit of an in-flight connection attempt; dispose uses it to end a waiting ensureConnected immediately. */
  private failPendingConnect: ((error: Error) => void) | undefined;
  private readonly disconnectEmitter = new Emitter<RemoteDisconnectEvent>();
  readonly onDidDisconnect = this.disconnectEmitter.event;

  private readonly onClientError = (error: unknown): void => {
    if (this.disposed) {
      // when ssh2 destroys the socket after ready timeout, the close/end phase may emit error again.
      // listeners kept during dispose exist only to absorb such late events; they must not re-report upward or trigger uncaught exceptions.
      return;
    }
    // read connected first: reportDisconnect clears it, and a post-ready client-timeout comes only from Keepalive.
    const normalizedError = normalizeSSHConnectError(error, {
      established: this.connected,
      additionalVerificationPrompted: this.additionalVerificationPrompted,
    });
    // after ready, ssh2 still emits "error" events if the underlying connection jitters.
    // without a standing listener, Node would throw it as an uncaught exception and could crash the host process.
    // record the error details before reporting the disconnect here; once upper layers get the disconnect they exit the host, which would lose the real error text.
    console.error("[ssh] client error:", normalizedError);
    this.reportDisconnect("error", normalizedError);
  };

  private readonly onClientClose = (): void => {
    this.reportDisconnect("close");
  };

  private readonly onClientEnd = (): void => {
    this.reportDisconnect("end");
  };

  constructor(options: SSHBackendOptions) {
    this.client = new SSHClient();
    this.client.on("error", this.onClientError);
    this.client.on("close", this.onClientClose);
    this.client.on("end", this.onClientEnd);
    this.config = buildSSHConnectConfig({
      host: options.host,
      port: options.port,
      username: options.username,
      privateKey: options.privateKey,
      passphrase: options.privateKeyPassphrase,
      password: options.password,
      agent: options.agent,
    });
    if (resolveSparkRuntimeEnv(process.env) === "development") {
      this.config.debug = (message: string) => {
        // when SSH ready timeout exposes only client-timeout, you cannot tell whether it is stuck at TCP, negotiation or auth.
        // dump ssh2 handshake details in development only; CHANNEL_DATA / EXTENDED_DATA are command stdout/stderr packets
        // that flood the log chunk-by-chunk during downloads, so filter them out to keep the connection window and electron logs from drowning in low-level transport events.
        if (!shouldLogSSHDebugMessage(message)) {
          return;
        }
        console.debug(`[ssh2] ${message}`);
      };
    }
    if (typeof options.password === "string" && options.password.length > 0) {
      // the `ssh2` type definitions omit the keyboard-interactive event, but the runtime does support it.
      // cast locally to the EventEmitter interface here, avoiding downgrading the whole block to any for one event.
      (
        this.client as unknown as {
          on(event: string, listener: (...args: unknown[]) => void): void;
        }
      ).on(
        "keyboard-interactive",
        createKeyboardInteractiveResponder(options.password, () => {
          this.additionalVerificationPrompted = true;
        }) as unknown as (...args: unknown[]) => void,
      );
    }
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error("The SSH backend was released, cannot reconnect");
    }
  }

  private async ensureConnected(): Promise<void> {
    // a connection cancel releases the backend first, but a late deploy/cleanup continuation may still
    // call ensureConnected. The ssh2 Client supports connect again after end, so the backend boundary must stop old credentials from resurrecting.
    this.assertNotDisposed();
    if (this.connected) return;
    return new Promise((resolve, reject) => {
      const settle = () => {
        this.client.off("ready", handleReady);
        this.client.off("error", handleConnectError);
        this.failPendingConnect = undefined;
      };
      const handleReady = () => {
        settle();
        this.connected = true;
        this.hasEverConnected = true;
        this.disconnectReported = false;
        resolve();
      };
      const handleConnectError = (error: unknown) => {
        settle();
        reject(
          normalizeSSHConnectError(error, {
            additionalVerificationPrompted: this.additionalVerificationPrompted,
          }),
        );
      };
      // Bug cause: after ssh2 receives the server banner, if dispose calls end() before auth completes, ssh2 emits neither
      // ready nor error, and even clears the 60s readyTimeout. The old logic waited only on ready/error, so the Promise never settled:
      // after the startup reconnect's 10s timeout released the backend, the device sat at "connecting", and later manual connects joined this
      // never-settling attempt (ZCT-2112827425880723456). Fix: dispose fails the in-flight attempt immediately through this exit,
      // and the manager writes back failed and removes the flight. close is not used for the judgment because when the same ssh2 Client reconnects,
      // the old connection's close can arrive late and is indistinguishable from this attempt's.
      this.failPendingConnect = (error) => {
        settle();
        reject(error);
      };
      this.client.once("ready", handleReady);
      this.client.once("error", handleConnectError);
      this.additionalVerificationPrompted = false;
      this.client.connect(this.config);
    });
  }

  private reportDisconnect(reason: RemoteDisconnectReason, error?: Error): void {
    const shouldReport =
      !this.disposed && !this.disconnectReported && (this.connected || this.hasEverConnected);

    this.connected = false;
    this.homeDirPromise = null;

    if (!shouldReport) {
      return;
    }

    this.disconnectReported = true;
    this.disconnectEmitter.fire(error ? { reason, error } : { reason });
  }

  async detect(): Promise<RemoteEnvironment> {
    await this.ensureConnected();
    // Bug cause: cold start used to create three serial SSH exec channels for platform, arch and kernel ostype,
    // eating most of the 10-second recovery budget on environment probing alone. One POSIX channel also avoids the first-time multi-channel race.
    const output = await this.execSimple(
      "printf 'platform='; uname -s; printf 'arch='; uname -m; printf 'kernel='; " +
        "if [ -r /proc/sys/kernel/ostype ]; then cat /proc/sys/kernel/ostype; else printf '\\n'; fi",
    );
    const readField = (name: string): string =>
      output
        .split(/\r?\n/u)
        .find((line) => line.startsWith(`${name}=`))
        ?.slice(name.length + 1)
        .trim() ?? "";
    const reportedPlatform = normalizeRemotePlatform(readField("platform"));
    const arch = normalizeRemoteArch(readField("arch"));
    const kernelOstype = readField("kernel");
    const platform = resolveRemotePlatform(reportedPlatform, kernelOstype);

    if (platform !== reportedPlatform) {
      console.warn(
        `[ssh] detect: uname reported ${reportedPlatform}, but kernel ostype is ${kernelOstype}; fallback to ${platform}`,
      );
    }

    return { platform, arch };
  }

  async upload(
    localPath: string,
    remotePath: string,
    options?: RemoteUploadOptions,
  ): Promise<void> {
    throwIfUploadAborted(options?.signal);
    await this.ensureConnected();
    this.assertNotDisposed();
    const resolved = await this.resolveRemotePath(remotePath);
    throwIfUploadAborted(options?.signal);
    this.assertNotDisposed();
    const uploadLabel = formatSSHUploadLabel(resolved);
    console.log(`[ssh] upload: resolved ${uploadLabel} to ${resolved}`);
    const dir = posix.dirname(resolved);
    await this.execSimple(`mkdir -p ${quotePosixShellArg(dir)}`);

    if (this.execUploadOnly) {
      // exec-only caches only the transport capability; each upload's own cancel signal and progress callback must not be dropped,
      // otherwise resources after the first SFTP fallback escape connection cancellation and the UI stops updating progress.
      await this.uploadViaExec(localPath, resolved, options);
      return;
    }

    try {
      await this.uploadViaSftp(localPath, resolved, options);
    } catch (error) {
      if (!this.shouldFallbackToExecUpload(error)) {
        throw error;
      }

      // some gateways / jump-host SSH setups land exec and SFTP on different filesystem views.
      // in that case the earlier `mkdir -p` already proved the shell view writable, yet SFTP writing the same path still reports NO_SUCH_FILE.
      // fall back to `cat > file` here, forcing reuse of the verified shell channel, so "gateway does not support direct SFTP writes" is not misread as a connection failure.
      // retrying SFTP on the same backend would only fail repeatedly and spam logs, so remember the exec-only state after the first capability failure;
      // a new connection creates a new backend, which naturally re-probes SFTP capability.
      this.execUploadOnly = true;
      console.warn(
        `[ssh] upload: switching ${uploadLabel} from sftp to exec pipe after ${this.describeUploadFailure(error)}`,
      );
      await this.uploadViaExec(localPath, resolved, options);
    }
  }

  async exec(command: string): Promise<StdioStream> {
    await this.ensureConnected();
    // a cancellation barrier may slip between ensureConnected's await and actually creating the channel; validate again.
    this.assertNotDisposed();
    return new Promise((resolve, reject) => {
      // SSH exec hands off to the remote user's default shell first; fish treats POSIX syntax like `download=` in deploy scripts as an error.
      // enter /bin/sh uniformly at the SSH boundary, guaranteeing remote deploy, preflight and server startup scripts all run with the POSIX shell semantics the project declares.
      this.client.exec(buildPosixShellExecCommand(command), (err, channel) => {
        if (err) return reject(err);

        const onClose = createCloseEventController();
        let fired = false;
        const fireOnce = (code: number) => {
          if (fired) return;
          fired = true;
          // remote deploy runs many short commands; code=0 success logs have no troubleshooting value and flood the output.
          // keep only failure exit codes here; the normal flow is expressed by the upper layer's stage and progress logs.
          if (code !== 0) {
            console.warn(`[ssh] exec channel failed: code=${code}`);
          }
          onClose.fire(code);
        };

        // ssh2 channels may fire 'exit' before 'close', or sometimes
        // only one of them. Listen to both to be safe.
        // when ssh2 receives exit-signal, code is null; when no exit information arrives at all, close carries no argument.
        // neither case is success; see resolveRemoteExitCode.
        channel.on("exit", (code: number | null, signal?: string) => {
          fireOnce(resolveRemoteExitCode(code, signal));
        });
        channel.on("close", (code?: number | null, signal?: string) => {
          fireOnce(resolveRemoteExitCode(code, signal));
        });

        resolve({
          stdin: channel.stdin,
          stdout: channel,
          stderr: channel.stderr,
          onClose: onClose.event,
        });
      });
    });
  }

  async openDirectTcpChannel(port: number): Promise<Duplex> {
    if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
      throw new Error(`Invalid remote TCP port: ${port}`);
    }
    await this.ensureConnected();
    return await new Promise<Duplex>((resolve, reject) => {
      this.client.forwardOut("127.0.0.1", 0, "127.0.0.1", port, (error, channel) => {
        if (error) reject(error);
        else resolve(channel);
      });
    });
  }

  async exists(remotePath: string): Promise<boolean> {
    try {
      const resolvedRemotePath = await this.resolveRemotePath(remotePath);
      const result = await this.execSimple(
        `test -f ${quotePosixShellArg(resolvedRemotePath)} && printf OK`,
      );
      return result.trim() === "OK";
    } catch {
      return false;
    }
  }

  async readFile(remotePath: string): Promise<string> {
    const resolvedRemotePath = await this.resolveRemotePath(remotePath);
    return this.execSimple(`cat ${quotePosixShellArg(resolvedRemotePath)}`);
  }

  /** Execute a simple command and return stdout as string */
  private execSimple(command: string): Promise<string> {
    this.assertNotDisposed();
    return new Promise((resolve, reject) => {
      // execSimple also executes POSIX fragments (e.g. `[ -r ... ]`, variable expansion).
      // keep the same shell policy layer as exec here, so detect/exists/readFile do not fail before deploy under a fish default shell.
      this.client.exec(buildPosixShellExecCommand(command), (err, channel) => {
        if (err) return reject(err);
        let stdout = "";
        let stderr = "";
        let done = false;
        let exitCode: number | null = null;

        channel.on("data", (chunk: Buffer) => {
          stdout += chunk.toString();
        });
        channel.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString();
        });

        const finish = (code: number) => {
          if (done) return;
          done = true;
          if (code !== 0) {
            reject(new Error(`Command failed (code ${code}): ${stderr || stdout}`));
          } else {
            resolve(stdout);
          }
        };

        // on short commands ssh2 may emit exit first, then dispatch stdout data asynchronously.
        // do not finish on the exit event: later data would be lost, leaving platform/arch occasionally empty.
        // settle uniformly on close here, preferring the real exit code recorded by exit, avoiding misjudged success.
        channel.on("exit", (code: number | null, signal?: string) => {
          exitCode = resolveRemoteExitCode(code, signal);
        });
        channel.on("close", (code?: number | null, signal?: string) => {
          finish(exitCode ?? resolveRemoteExitCode(code, signal));
        });
      });
    });
  }

  private async resolveHomeDir(): Promise<string> {
    if (this.homeDirPromise) {
      return this.homeDirPromise;
    }

    this.homeDirPromise = this.execSimple('printf %s "$HOME"').then((homeDir) => homeDir.trim());
    return this.homeDirPromise;
  }

  private shouldFallbackToExecUpload(error: unknown): boolean {
    const uploadFailureKind = (error as SSHUploadFailure | undefined)?.uploadFailureKind;
    return uploadFailureKind === "sftp-session" || uploadFailureKind === "sftp-write";
  }

  private describeUploadFailure(error: unknown): string {
    const uploadFailureKind = (error as SSHUploadFailure | undefined)?.uploadFailureKind;
    const errorLabel = formatSSHUploadError(error);
    return uploadFailureKind ? `${uploadFailureKind} failure (${errorLabel})` : errorLabel;
  }

  private async uploadViaSftp(
    localPath: string,
    resolvedRemotePath: string,
    options?: RemoteUploadOptions,
  ): Promise<void> {
    throwIfUploadAborted(options?.signal);
    this.assertNotDisposed();
    const uploadLabel = formatSSHUploadLabel(resolvedRemotePath);
    const totalBytes = await readLocalFileSize(localPath);
    const progressReporter = createSSHUploadProgressReporter("sftp", uploadLabel, totalBytes);
    const reportProgress = (uploadedBytes: number, force: boolean) => {
      progressReporter(uploadedBytes, force);
      options?.onProgress?.({ uploadedBytes, totalBytes: totalBytes ?? 0 });
    };

    return new Promise((resolve, reject) => {
      this.client.sftp((err, sftp) => {
        if (err) {
          // session/write failures are uniformly downgraded and warn-logged once by upload(); logging error here first
          // would make one recoverable event show both error + warn, misleadingly looking like a deploy failure.
          reject(markSSHUploadFailure(err, "sftp-session", "Failed to open SFTP session"));
          return;
        }
        console.log(
          `[ssh] upload: started via sftp for ${uploadLabel} (${localPath} -> ${resolvedRemotePath})`,
        );

        const readStream = createReadStream(localPath);
        const writeStream = sftp.createWriteStream(resolvedRemotePath);
        let transferredBytes = 0;
        let settled = false;
        let suppressFollowupStreamErrors = false;

        const resolveOnce = () => {
          if (settled) {
            return;
          }
          settled = true;
          options?.signal?.removeEventListener("abort", abortOnce);
          reportProgress(transferredBytes, true);
          console.log(`[ssh] upload: completed via sftp for ${uploadLabel}`);
          sftp.end();
          resolve();
        };

        const rejectOnce = (error: unknown, kind: SSHUploadFailureKind, message: string) => {
          if (settled) {
            return;
          }
          settled = true;
          options?.signal?.removeEventListener("abort", abortOnce);
          suppressFollowupStreamErrors = true;
          // if the local read stream is not stopped right after an SFTP failure, it keeps reading the file to 100%,
          // and the UI keeps flashing bogus `[sftp] upload progress` lines after the switch to exec pipe.
          // actively stop both streams the moment it fails, so the first upload method's progress logs stop immediately.
          // do not feed the original error back into destroy, or the cleanup path itself raises another round of duplicate error logs.
          readStream.unpipe(writeStream);
          readStream.destroy();
          const destroyableWriteStream = writeStream as NodeJS.WritableStream & {
            destroy?: (error?: Error) => void;
          };
          if (typeof destroyableWriteStream.destroy === "function") {
            destroyableWriteStream.destroy();
          }
          sftp.end();
          reject(markSSHUploadFailure(error, kind, message));
        };

        const abortOnce = () => {
          rejectOnce(createUploadAbortError(), "aborted", "Remote upload canceled");
        };
        if (options?.signal?.aborted) {
          abortOnce();
          return;
        }
        options?.signal?.addEventListener("abort", abortOnce, { once: true });

        readStream.on("data", (chunk: Buffer) => {
          if (settled) {
            return;
          }
          transferredBytes += chunk.length;
          reportProgress(transferredBytes, false);
        });
        writeStream.on("close", resolveOnce);
        writeStream.on("error", (error: Error) => {
          if (settled || suppressFollowupStreamErrors) {
            return;
          }
          rejectOnce(error, "sftp-write", `Failed to write ${resolvedRemotePath} over SFTP`);
        });
        readStream.on("error", (error: Error) => {
          if (settled || suppressFollowupStreamErrors) {
            return;
          }
          console.error(
            `[ssh] upload: local read failed for ${uploadLabel}: ${formatSSHUploadError(error)}`,
          );
          rejectOnce(error, "local-read", `Failed to read local file ${localPath}`);
        });
        readStream.pipe(writeStream);
      });
    });
  }

  private async uploadViaExec(
    localPath: string,
    resolvedRemotePath: string,
    options?: RemoteUploadOptions,
  ): Promise<void> {
    const uploadLabel = formatSSHUploadLabel(resolvedRemotePath);
    const totalBytes = await readLocalFileSize(localPath);
    const progressReporter = createSSHUploadProgressReporter("exec", uploadLabel, totalBytes);
    const reportProgress = (uploadedBytes: number, force: boolean) => {
      progressReporter(uploadedBytes, force);
      options?.onProgress?.({ uploadedBytes, totalBytes: totalBytes ?? 0 });
    };
    throwIfUploadAborted(options?.signal);
    const parentDir = posix.dirname(resolvedRemotePath);
    const command = `mkdir -p ${quotePosixShellArg(parentDir)} && cat > ${quotePosixShellArg(resolvedRemotePath)}`;
    console.log(
      `[ssh] upload: started via exec pipe for ${uploadLabel} (${localPath} -> ${resolvedRemotePath})`,
    );
    const stream = await this.exec(command);

    await new Promise<void>((resolve, reject) => {
      const readStream = createReadStream(localPath);
      const stdin = stream.stdin;
      let transferredBytes = 0;
      let settled = false;

      const finishWithError = (error: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        options?.signal?.removeEventListener("abort", abortOnce);
        readStream.destroy();
        const destroyableStdin = stdin as NodeJS.WritableStream & {
          destroy?: (reason?: Error) => void;
        };
        if (typeof destroyableStdin.destroy === "function") {
          destroyableStdin.destroy(error);
        } else {
          stdin.end();
        }
        reject(error);
      };

      const abortOnce = () => finishWithError(createUploadAbortError());
      if (options?.signal?.aborted) {
        abortOnce();
        return;
      }
      options?.signal?.addEventListener("abort", abortOnce, { once: true });

      readStream.on("error", (error) => finishWithError(error));
      readStream.on("data", (chunk: Buffer) => {
        transferredBytes += chunk.length;
        reportProgress(transferredBytes, false);
      });
      stdin.on("error", (error: Error) => finishWithError(error));
      readStream.pipe(stdin);
      stream.onClose((code) => {
        if (settled) {
          return;
        }
        settled = true;
        options?.signal?.removeEventListener("abort", abortOnce);
        reportProgress(transferredBytes, true);
        if (code !== 0) {
          console.error(`[ssh] upload: exec pipe failed for ${uploadLabel}: exit code ${code}`);
          reject(new Error(`SSH exec upload failed with exit code ${code}`));
          return;
        }
        console.log(`[ssh] upload: completed via exec pipe for ${uploadLabel}`);
        resolve();
      });
    });
  }

  private async resolveRemotePath(remotePath: string): Promise<string> {
    const homeDir = await this.resolveHomeDir();
    return resolvePosixHomePath(remotePath, homeDir);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    // fail the in-flight connection first and detach the ready listener: a late ready will not mark a cancelled connection connected with old credentials,
    // and there is no need to wait for socket close (which can take until the OS connect timeout when TCP never established).
    this.failPendingConnect?.(new Error("The SSH backend was released, cannot reconnect"));
    // after a first handshake failure, ssh2 may keep emitting error past socket end/close.
    // keep onClientError as a no-op sink after dispose; it must not be removed early on the end/close event sequence,
    // otherwise a late event escapes as an uncaughtException and takes down the other workspaces sharing the Window Host.
    // the client is held only by the current backend and its listeners are reclaimed with it; here, not crashing during teardown comes first.
    this.client.off("close", this.onClientClose);
    this.client.off("end", this.onClientEnd);
    this.client.end();
    this.connected = false;
    this.disconnectEmitter.dispose();
  }
}

import { STORAGE_MIGRATION_COMMAND } from "@spark/shared/sqlite-migrations";
import { SPARK_PLUGIN_ID_ENV_KEY } from "@spark/shared/mcp";
import { interceptTuiStderr, isTuiInvocation } from "./tui-stderr.js";
import { interceptKnownRuntimeWarnings } from "./runtime-warnings.js";
import { installStderrConsoleBoundary } from "./protocol-console.js";
import { setCliProcessTitle, setPluginHostProcessTitle } from "./process-name.js";
import { applyCliRuntimeEnvSanitization, mintStandaloneCuaCredentialsIfEligible } from "./env.js";
import { ensureSeaRuntimeTools } from "./sea-runtime-tools.js";
import { isPluginHostInvocation, runPluginHostCommand } from "./plugin-host-command.js";
import { scheduleCliExitWatchdog } from "./shutdown.js";
import { installCliProcessErrorBoundary } from "./process-errors.js";
import { installProtocolStderrBoundary } from "./protocol-stderr.js";
import { createProtocolProcessLifecycle } from "./protocol-lifecycle.js";
import { isProtocolServerInvocation } from "./arguments.js";

void main();

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  // The storage mode can also run inside a Host Worker; it must not rename the process of the whole Host.
  if (argv[0] !== STORAGE_MIGRATION_COMMAND && !argv.includes("--prepare-storage")) {
    // The plugin host reuses the CLI entry; a uniform rename would mislabel the MCP process as Agent, so name by role before loading plugins.
    if (isPluginHostInvocation(argv)) {
      setPluginHostProcessTitle(process.env[SPARK_PLUGIN_ID_ENV_KEY]);
    } else {
      setCliProcessTitle();
    }
  }
  // A few paths inside the real spark CLI process may still read process.env directly.
  // The entry first scrubs the NODE_ENV, proxy and certificate variables injected by the user shell; network variables are only sealed for later restoration by Bash/tool children.
  applyCliRuntimeEnvSanitization(process.env);
  const isProtocol = argv[0] === STORAGE_MIGRATION_COMMAND || isProtocolServerInvocation(argv);
  const isTui = isTuiInvocation(argv);
  mintStandaloneCuaCredentialsIfEligible({
    isProtocol,
    isPluginHost: isPluginHostInvocation(argv),
    platform: process.platform,
  });
  if (isProtocol) installProtocolStderrBoundary(process.stderr);
  const lifecycle =
    isProtocol && argv[0] !== STORAGE_MIGRATION_COMMAND && !argv.includes("--prepare-storage")
      ? createProtocolProcessLifecycle()
      : undefined;
  // The stdout of app-server/agent-server is a strict Spark Protocol frame channel; ordinary output like console.debug
  // from third-party SDKs must not be written to stdout directly. The process-level console must be redirected to stderr
  // before loading run/bootstrap, otherwise any ordinary log line from any dependency triggers a transport JSON parse crash.
  // The TUI owns stdout exclusively too; the AI SDK first hint uses console.info and must not bypass the stderr capture.
  const restoreConsole =
    isProtocol || isTui ? installStderrConsoleBoundary(process.stderr) : undefined;
  const runtimeWarnings = interceptKnownRuntimeWarnings(process.stderr);
  const tuiStderr = isTui ? interceptTuiStderr(process.stderr) : undefined;
  const stderr = tuiStderr?.passthrough ?? process.stderr;
  const disposeProcessErrorBoundary = isProtocol
    ? installCliProcessErrorBoundary({
        stderr,
        onFatal: (reason) => {
          if (lifecycle)
            lifecycle.requestShutdown(new Error("Uncaught process error", { cause: reason }));
          else process.exit(1);
        },
      })
    : undefined;

  try {
    if (argv[0] !== STORAGE_MIGRATION_COMMAND && !argv.includes("--prepare-storage"))
      Object.assign(process.env, await ensureSeaRuntimeTools());
    lifecycle?.signal.throwIfAborted();
    const context = {
      argv,
      stderr,
      stdin: process.stdin,
      stdout: process.stdout,
    };
    // plugin-host only carries plugins; importing run first would evaluate the Agent, tool registries and workflow modules,
    // so every MCP child would hold the whole business dependency set even without ever creating an AgentRuntime.
    if (isPluginHostInvocation(argv)) {
      process.exitCode = await runPluginHostCommand(context, argv.slice(1));
      return;
    }
    if (argv[0] !== STORAGE_MIGRATION_COMMAND && !argv.includes("--prepare-storage")) {
      const { prepareCliProviderRuntimeEnv } = await import("./provider-runtime-env.js");
      Object.assign(
        process.env,
        await prepareCliProviderRuntimeEnv({
          argv,
          env: process.env,
        }),
      );
    }
    lifecycle?.signal.throwIfAborted();
    const { run } = await import("./run.js");
    lifecycle?.signal.throwIfAborted();
    const exitCode = await run(context, {
      protocolLifecycle: lifecycle,
      protocolInput: lifecycle?.input,
    });

    process.exitCode = exitCode;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    stderr.write(`${message}\n`);
    process.exitCode = 1;
  } finally {
    await waitForPendingWarnings();
    // The lifecycle and stderr guard are kept until actual exit; late errors must not recover into recursively writing the broken stream.
    if (lifecycle) {
      await lifecycle.complete(normalizeProcessExitCode(process.exitCode));
    } else {
      if (tuiStderr) {
        tuiStderr.restore();
      }
      runtimeWarnings.restore();
      disposeProcessErrorBoundary?.();
      // The main() of plugin-host returns after MCP server.connect() completes, but at that moment the
      // stdio handle is exactly the survival condition of the service. A one-shot CLI watchdog must not misjudge it as a leak and force-exit.
      const exitCode = normalizeProcessExitCode(process.exitCode);
      if (!isPluginHostInvocation(argv) || exitCode !== 0) {
        scheduleCliExitWatchdog({ exitCode });
      }
      restoreConsole?.();
    }
  }
}

function normalizeProcessExitCode(exitCode: string | number | null | undefined): number {
  if (typeof exitCode === "number" && Number.isInteger(exitCode)) return exitCode;
  if (typeof exitCode === "string") {
    const parsed = Number(exitCode);
    if (Number.isInteger(parsed)) return parsed;
  }
  return 0;
}

function waitForPendingWarnings(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

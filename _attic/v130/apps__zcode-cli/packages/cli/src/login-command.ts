import { formatJson } from "@spark/core";
import { createInterface } from "node:readline";
import type { GlobalOptions, RunContext } from "@spark/shared-types";
import { loadBootstrapModule } from "./bootstrap-loader.js";
import { loadCliDotenv } from "./env.js";
import type { RunDependencies } from "./cli-types.js";
import { runGenericLogin, type GenericProviderWriter } from "./generic-login-runner.js";
import { bareLoginHelp, isVendorLoginId } from "./generic-provider-setup.js";
import { readFileSync } from "node:fs";

export async function runLoginCommand(
  ctx: RunContext,
  options: GlobalOptions,
  deps: RunDependencies,
  noBrowser: boolean,
  args: readonly string[] = [],
): Promise<number> {
  try {
    if (args[0] === undefined) {
      // No provider named: list the choices and contact nobody (no vendor default).
      ctx.stdout.write(bareLoginHelp());
      return 0;
    }
    const providerId = args[0];
    if (args[0] !== undefined && !isVendorLoginId(args[0])) {
      // Any other provider: key from a private file or env variable, never from the command line.
      const genericEnv = deps.env ?? process.env;
      const bootstrap = (await loadBootstrapModule()) as unknown as {
        createGenericProviderWriter?: (env: typeof genericEnv) => GenericProviderWriter;
      };
      const writer =
        (deps as { genericProviderWriter?: GenericProviderWriter }).genericProviderWriter ??
        bootstrap.createGenericProviderWriter?.(genericEnv);
      if (!writer) {
        throw new Error("Generic provider setup is not available in this build.");
      }
      return await runGenericLogin(args, {
        env: genericEnv,
        readKey: (path) => readFileSync(path, "utf8"),
        writer,
        write: (text) => ctx.stdout.write(text),
        writeError: (text) => ctx.stderr.write(text),
      });
    }
    if (args.length > 1 || (providerId !== "zai" && providerId !== "bigmodel")) {
      throw new Error("Usage: spark login [provider] [--key-file PATH | --key-env NAME] [--base-url URL] [--api openai|anthropic|chat] [--model NAME]");
    }
    const env = deps.env ?? process.env;
    const workingDirectory = (deps.cwd ?? process.cwd)();
    const dotenvResult = (deps.loadDotenv ?? loadCliDotenv)({
      cwd: workingDirectory,
      env,
    });

    if (dotenvResult.error) {
      throw new Error(`Failed to load environment file: ${dotenvResult.path}`, {
        cause: dotenvResult.error,
      });
    }

    const login = deps.loginZCodeCli ?? (await loadBootstrapModule()).loginZCodeCli;
    const result = await login({
      env,
      noBrowser,
      providerId,
      onAuthorizeUrl: (data) => {
        writeAuthorizeUrl(ctx, options, data.authorize_url, noBrowser, providerId);
      },
      onBrowserOpen: (browser) => {
        if (!options.json && !browser.opened) {
          ctx.stdout.write(`Browser open failed: ${browser.reason ?? "unknown error"}\n`);
        }
      },
    });

    if (options.json) {
      ctx.stdout.write(
        formatJson({
          status: "ready",
          provider: result.providerId,
          user: {
            user_id: result.user.user_id,
            ...(result.user.email ? { email: result.user.email } : {}),
            ...(result.user.name ? { name: result.user.name } : {}),
            ...(result.user.avatar ? { avatar: result.user.avatar } : {}),
          },
          model: result.model,
          credentialsPath: result.credentialsPath,
          configPath: result.configPath,
          browserOpened: result.browser?.opened ?? false,
        }),
      );
      return 0;
    }

    ctx.stdout.write(
      [
        `Login successful${formatUserLabel(result.user)}.`,
        `Model: ${result.model}`,
        `Credentials: ${result.credentialsPath}`,
        `Model selection: ${result.configPath}`,
      ].join("\n") + "\n",
    );
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.stderr.write(`Error: ${message}\n`);
    // A vendor sign-in that cannot connect while the vendor address switch is off: say so plainly.
    const loginEnv = deps.env ?? process.env;
    if (
      message === "fetch failed" &&
      args[0] !== undefined &&
      isVendorLoginId(args[0]) &&
      loginEnv["SPARK_ALLOW_VENDOR_ENDPOINTS"] !== "1"
    ) {
      ctx.stderr.write(
        "Note: the Z.ai and BigModel addresses are switched off in this copy, so this sign-in cannot connect. Set SPARK_ALLOW_VENDOR_ENDPOINTS=1 only if you want it to.\n",
      );
    }
    if (options.verbose && error instanceof Error && error.stack) {
      ctx.stderr.write(`${error.stack}\n`);
    }
    return 1;
  }
}

export async function runLogoutCommand(
  ctx: RunContext,
  options: GlobalOptions,
  deps: RunDependencies,
  assumeYes = false,
): Promise<number> {
  try {
    const env = deps.env ?? process.env;
    const workingDirectory = (deps.cwd ?? process.cwd)();
    const dotenvResult = (deps.loadDotenv ?? loadCliDotenv)({
      cwd: workingDirectory,
      env,
    });

    if (dotenvResult.error) {
      throw new Error(`Failed to load environment file: ${dotenvResult.path}`, {
        cause: dotenvResult.error,
      });
    }

    // Spark: API keys he typed in himself are his data. Ask before removing them;
    // warn, never block: --yes skips, a No answer aborts and keeps everything.
    const confirmManualKeyRemoval = (count: number): Promise<boolean> => {
      if (!ctx.stdin.isTTY) {
        ctx.stderr.write(
          `Logging out also removes ${count} API key(s) you entered. Re-run with --yes to confirm in a non-interactive shell.\n`,
        );
        return Promise.resolve(false);
      }
      return new Promise((resolvePrompt) => {
        const rl = createInterface({ input: ctx.stdin, output: ctx.stdout });
        rl.question(
          `This also removes ${count} API keys you entered. Continue? [y/N] `,
          (answer) => {
            rl.close();
            resolvePrompt(/^y(es)?$/i.test(answer.trim()));
          },
        );
      });
    };

    const logout = deps.logoutZCodeCli ?? (await loadBootstrapModule()).logoutZCodeCli;
    const result = await logout({ env, assumeYes, confirmManualKeyRemoval });

    if (result.cancelled) {
      if (!ctx.stdin.isTTY) {
        return 1;
      }
      if (options.json) {
        ctx.stdout.write(
          formatJson({
            status: "cancelled",
            provider: "zai",
            credentialsPath: result.credentialsPath,
          }),
        );
        return 0;
      }
      ctx.stdout.write("Aborted. Still logged in; nothing was removed.\n");
      return 0;
    }

    if (options.json) {
      ctx.stdout.write(
        formatJson({
          status: "logged_out",
          provider: "zai",
          credentialsPath: result.credentialsPath,
        }),
      );
      return 0;
    }

    ctx.stdout.write(
      `Logged out from Coding Plan accounts. Credentials: ${result.credentialsPath}\n`,
    );
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.stderr.write(`Error: ${message}\n`);
    if (options.verbose && error instanceof Error && error.stack) {
      ctx.stderr.write(`${error.stack}\n`);
    }
    return 1;
  }
}

function writeAuthorizeUrl(
  ctx: RunContext,
  options: GlobalOptions,
  authorizeUrl: string,
  noBrowser: boolean,
  providerId: "zai" | "bigmodel",
): void {
  const target = options.json ? ctx.stderr : ctx.stdout;
  if (noBrowser) {
    target.write(`Open this URL to sign in:\n${authorizeUrl}\n`);
    return;
  }

  target.write(
    `Opening browser for ${providerId === "bigmodel" ? "BigModel" : "Z.AI"} authorization.\nFallback URL:\n${authorizeUrl}\n`,
  );
}

function formatUserLabel(user: { email?: string; name?: string; user_id: string }): string {
  const label = user.name || user.email || user.user_id;
  return label ? ` as ${label}` : "";
}

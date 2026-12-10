import { generateKeyPairSync } from "node:crypto";
import { mkdir } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import ssh2 from "ssh2";
import { TID_SSH_PASSWORD_INPUT } from "@spark/shared/test-ids";
import { clearAppData, setInputValueByTestIdDom } from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import {
  clickLastEnabledSSHDialogButton,
  fillSSHPasswordSettings,
  openRemoteConnectionSelection,
  prepareSSHConnectionPage,
  waitForSSHError,
} from "#e2e/helpers/ssh-remote-p0";

const MARKER = "E2E_SSH_UNSUPPORTED_TARGET_ERRORS";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/ssh-unsupported-target-errors",
);

interface TargetCase {
  id: string;
  env: string;
  title: string;
  reason: string;
  forbidden: string[];
  /** The raw diagnostic fragment that must be kept in the collapsed "Details". */
  details?: string;
  /** The architecture is rejected only when the user confirms install and the release package is resolved: click "Install and continue" first, then wait for the error. */
  confirmInstall?: boolean;
}

// RDUX-11-05, 07: two kinds of "unsupported target" failures from the 3.14/3.15 remote feedback review, second-factor verification and the Windows native shell,
// the connecting screen must give a dedicated reason, rather than "Check your password", "Remote environment check failed" or garbled text.
// RDUX-11-06 (old glibc rejection) has been withdrawn: old glibc / musl now only warn in the connection log and continue,
// covered by the old-glibc sub-case of conversation-session-r3-install-environment.
// RDUX-11-08: garbled text alone is not Windows evidence; the preflight failure must be kept and the raw stderr retained.
// RDUX-11-09: the number of prompt rounds is not second-factor evidence; a host that repeatedly asks for Password and gets a wrong password is still an authentication failure.
// RDUX-11-10: when the architecture is unsupported (riscv64), show that the system is unsupported, and the details keep the full Chinese reason.
const CASES: TargetCase[] = [
  {
    id: "RDUX-11-05",
    env: "SPARK_E2E_SSH_SECOND_FACTOR_TARGET",
    title: "服务器要求额外验证",
    reason: "当前只支持密码、私钥和 SSH agent 登录",
    forbidden: ["请检查 SSH 用户名、密码或私钥"],
  },
  {
    // The login shell simulates a Chinese PowerShell: the GBK error carries the English CommandNotFoundException signature.
    id: "RDUX-11-07",
    env: "SPARK_E2E_SSH_WINDOWS_SHELL_TARGET",
    title: "不支持该设备的系统",
    reason: "WSL",
    forbidden: ["远端环境检查失败", "�"],
  },
  {
    // The login shell outputs only a GBK error (Chinese cmd's "The system cannot find the path specified.") and exits non-zero.
    id: "RDUX-11-08",
    env: "SPARK_E2E_SSH_GARBLED_SHELL_TARGET",
    title: "远端环境检查失败",
    reason: "设备环境不满足安装要求",
    forbidden: ["不支持该设备的系统"],
    details: "�",
  },
  {
    // `uname -m` in PATH is wrapped to report riscv64; the probe succeeds. The install confirmation preview swallows the resolution failure,
    // and the release resolver rejects the architecture only after the user confirms install.
    // Bug scenario: the reason is written as "Linux / macOS", redaction treats the `/` after the space as a path, and the details are left with only "Linux [redacted-path]".
    id: "RDUX-11-10",
    env: "SPARK_E2E_SSH_RISCV64_TARGET",
    title: "不支持该设备的系统",
    reason: "远程连接只支持 Linux 和 macOS",
    forbidden: ["下载失败", "远端环境检查失败"],
    details: "当前不支持 linux-riscv64 设备：远程服务只提供 Linux、macOS 的 x64 与 arm64 版本",
    confirmInstall: true,
  },
];

function readTarget(item: TargetCase) {
  // Format: user:password@host:port; the target is the local isolated Docker sshd, and the credentials are used only for the test container.
  const match = /^([^:@]+):([^@]+)@([^:]+):(\d+)$/u.exec(process.env[item.env]?.trim() ?? "");
  if (!match) throw new Error(`${MARKER}: ${item.env} 需要 user:password@host:port`);
  return {
    username: match[1]!,
    password: match[2]!,
    host: match[3]!,
    port: Number(match[4]),
  };
}

async function captureErrorScreen(name: string) {
  await mkdir(artifactDir, { recursive: true });
  for (const theme of ["light", "dark"]) {
    await browser.execute((value) => {
      const actions = (window as Window & { __testActions?: { setTheme(value: string): void } })
        .__testActions;
      if (!actions) throw new Error("Missing theme test actions");
      actions.setTheme(value);
    }, theme);
    for (const width of [1440, 900]) {
      await browser.electron.execute((electron, size) => {
        electron.BrowserWindow.getAllWindows()
          .find((window) => !window.isDestroyed())
          ?.setSize(size, 900);
      }, width);
      await browser.executeAsync((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
      await browser.saveScreenshot(join(artifactDir, `${name}-${theme}-${width}.png`));
    }
  }
}

// wdio loads the spec as native ESM, and the CJS ssh2 has no named exports, so only the default export can be used.
const { Server: SSHServer } = ssh2;

// RDUX-11-09: environment probe output for Linux x64, not installed; after the password is corrected the connection stops at the install confirmation, proving authentication passed.
const NOT_INSTALLED_PROBE_OUTPUT =
  "__FORGE_PROBE_PLATFORM__\nLinux\n__FORGE_PROBE_ARCH__\nx86_64\n" +
  "__FORGE_PROBE_ROOT__\n/home/dev/.spark/server\n__FORGE_PROBE_KERNEL__\nLinux\n" +
  "__FORGE_PROBE_LIBC__\nglibc 2.35\n__FORGE_PROBE_INSTALLED__\n0\n" +
  "__FORGE_PROBE_VERSION__\n\n__FORGE_PROBE_STATUS__\n\n__FORGE_PROBE_END__\n";

/**
 * A simulated server that asks `Password:` up to 3 times in a row within one keyboard-interactive exchange.
 * OpenSSH + Linux-PAM's pam_get_authtok reuses the cached password and cannot produce such a host, so it is started inside the test process.
 */
async function startRepeatedPasswordPromptServer(password: string) {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "pkcs1", format: "pem" },
  });
  const clients = new Set<{ end(): void }>();
  const server = new SSHServer({ hostKeys: [privateKey] }, (client) => {
    clients.add(client);
    client.on("close", () => clients.delete(client));
    client.on("error", () => undefined);
    client.on("authentication", (ctx) => {
      if (ctx.method !== "keyboard-interactive") {
        ctx.reject(["keyboard-interactive"]);
        return;
      }
      let round = 0;
      const ask = () =>
        ctx.prompt([{ prompt: "Password: ", echo: false }], (answers) => {
          if (answers[0] === password) ctx.accept();
          else if (++round < 3) ask();
          else ctx.reject();
        });
      ask();
    });
    client.on("session", (acceptSession) => {
      acceptSession().on("exec", (acceptExec) => {
        const stream = acceptExec();
        stream.write(NOT_INSTALLED_PROBE_OUTPUT);
        stream.exit(0);
        stream.end();
      });
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    port: (server.address() as AddressInfo).port,
    // While the app stops at the install confirmation the SSH connection stays; server.close waits for all connections to end, so disconnect proactively first.
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        for (const client of clients) client.end();
      }),
  };
}

async function confirmInstallInDialog(caseLabel: string) {
  await browser.waitUntil(
    () =>
      browser.execute(() => {
        const button = Array.from(
          document.querySelectorAll<HTMLButtonElement>('[data-testid="ssh-dialog"] button'),
        ).find(
          (item) =>
            !item.disabled && /^(安装并继续|Install and continue)$/u.test(item.innerText.trim()),
        );
        button?.click();
        return Boolean(button);
      }),
    { timeout: 60_000, interval: 500, timeoutMsg: `${caseLabel}: 没有出现安装确认` },
  );
}

async function closeSSHDialog() {
  await browser.keys("Escape");
  await $('[data-testid="ssh-dialog"]').waitForExist({ reverse: true, timeout: 15_000 });
}

describe(`${MARKER}: 不受支持目标的连接错误`, () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("RDUX-11-05/07/08/10 二次验证、Windows 原生 shell、乱码与不支持架构失败的原因", async function () {
    this.timeout(15 * 60_000);
    await prepareSSHConnectionPage(MARKER);
    await prepareV4ConversationE2E({ skipProvider: true });

    for (const item of CASES) {
      const target = readTarget(item);
      await openRemoteConnectionSelection();
      await $('[data-testid="remote-kind-ssh"]').click();
      await fillSSHPasswordSettings(target);
      await clickLastEnabledSSHDialogButton(MARKER);
      if (item.confirmInstall) await confirmInstallInDialog(`${MARKER} ${item.id}`);

      const errorText = await waitForSSHError(`${MARKER} ${item.id}`);
      expect(errorText).toContain(item.title);
      expect(errorText).toContain(item.reason);
      for (const text of item.forbidden) expect(errorText).not.toContain(text);
      if (item.details) {
        const details = await browser.execute(
          () => document.querySelector('[data-testid="ssh-error"] details pre')?.textContent ?? "",
        );
        expect(details).toContain(item.details);
      }
      const panel = await browser.execute(() => {
        const dialog = document.querySelector('[data-testid="ssh-dialog"]');
        return {
          // Second-factor verification must not lead the user to re-enter the password; the other two kinds also must not fall into the credential supplement interaction.
          passwordInError: Boolean(
            document.querySelector('[data-testid="ssh-error"] input[type="password"]'),
          ),
          installConfirmation: Array.from(dialog?.querySelectorAll("button") ?? []).some((button) =>
            /安装并继续|Install and continue/u.test(button.textContent ?? ""),
          ),
        };
      });
      expect(panel).toEqual({ passwordInError: false, installConfirmation: false });
      await captureErrorScreen(item.id);
      await closeSSHDialog();
    }
  });

  it("RDUX-11-09 重复问 Password 的主机输错密码后仍可就地补密码", async function () {
    this.timeout(5 * 60_000);
    const correctPassword = "e2e-correct-password";
    const server = await startRepeatedPasswordPromptServer(correctPassword);
    try {
      await openRemoteConnectionSelection();
      await $('[data-testid="remote-kind-ssh"]').click();
      await fillSSHPasswordSettings({
        username: "dev",
        password: "e2e-wrong-password",
        host: "127.0.0.1",
        port: server.port,
      });
      await clickLastEnabledSSHDialogButton(MARKER);

      // Bug scenario: the server asks for Password 3 times in the same round, and the old logic judged by round count as "additional verification required", giving no password box.
      const errorText = await waitForSSHError(`${MARKER} RDUX-11-09`);
      expect(errorText).toContain("SSH 认证失败");
      expect(errorText).not.toContain("服务器要求额外验证");
      const inlineCredentials = await browser.execute(() =>
        Boolean(
          document.querySelector('[data-testid="ssh-error"] input[type="password"]')?.closest("li"),
        ),
      );
      expect(inlineCredentials).toBe(true);
      await captureErrorScreen("RDUX-11-09");

      await setInputValueByTestIdDom(TID_SSH_PASSWORD_INPUT, correctPassword);
      await clickLastEnabledSSHDialogButton(MARKER);
      await browser.waitUntil(
        async () =>
          await browser.execute(() =>
            Array.from(
              document.querySelector('[data-testid="ssh-dialog"]')?.querySelectorAll("button") ??
                [],
            ).some((button) => /安装并继续|Install and continue/u.test(button.textContent ?? "")),
          ),
        {
          timeout: 60_000,
          interval: 500,
          timeoutMsg: `${MARKER} RDUX-11-09: 改正密码后没有进入安装确认`,
        },
      );
      await closeSSHDialog();
    } finally {
      await server.close();
    }
  });
});

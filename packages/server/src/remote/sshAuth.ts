import type { ConnectConfig } from "ssh2";
import { createHostKeyVerifier } from "@spark/server/remote/sshHostKeyMemory.js";
import type { PublicSparkErrorCode } from "@spark/shared";

export const SSH_READY_TIMEOUT_MS = 60_000;
export const SSH_KEEPALIVE_INTERVAL_MS = 15_000;
export const SSH_KEEPALIVE_COUNT_MAX = 3;
// ssh2 sends one heartbeat per interval and errors only when the COUNT_MAX + 1-th also gets no response, so it is 4 intervals.
const SSH_KEEPALIVE_TIMEOUT_MS = SSH_KEEPALIVE_INTERVAL_MS * (SSH_KEEPALIVE_COUNT_MAX + 1);

interface SSHConnectConfigInput {
  host: string;
  port?: number;
  username: string;
  privateKey?: string | Buffer;
  passphrase?: string;
  password?: string;
  agent?: string;
}

function isMissingPrivateKeyPassphraseMessage(message: string): boolean {
  return /encrypted .*private .*key detected, but no passphrase given/i.test(message);
}

function isInvalidPrivateKeyPassphraseMessage(message: string): boolean {
  return /(bad passphrase|key integrity check failed|unable to authenticate data)/i.test(message);
}

export function buildSSHConnectConfig(input: SSHConnectConfigInput): ConnectConfig {
  const hasPassword = typeof input.password === "string" && input.password.length > 0;

  // in password-login scenarios, unconditionally passing SSH_AUTH_SOCK makes ssh2 try agent public keys first.
  // some hosts have a small MaxAuthTries, so the public-key phase exhausts the auth attempts and even the correct password never gets in.
  // changed to "enable agent only when explicitly passed"; otherwise password mode disables the implicit agent by default.
  const resolvedAgent = input.agent ?? (hasPassword ? undefined : process.env["SSH_AUTH_SOCK"]);

  return {
    host: input.host,
    port: input.port ?? 22,
    username: input.username,
    privateKey: input.privateKey,
    passphrase: input.passphrase,
    password: hasPassword ? input.password : undefined,
    agent: resolvedAgent,
    // ssh2's default readyTimeout is 20s, easy to misjudge as a timeout on weak public networks or server jitter.
    // explicitly relax the connection handshake timeout here, giving genuinely slow connections a chance and keeping error normalization consistent with the actual config.
    readyTimeout: SSH_READY_TIMEOUT_MS,
    // after an SSH project goes idle, if NAT, a firewall or the server silently drops it, the stdio channel may not close right away.
    // enable SSH-level keepalive so ssh2 actively raises error/close after consecutive non-responses, avoiding UI tasks stuck in loading for a long time.
    keepaliveInterval: SSH_KEEPALIVE_INTERVAL_MS,
    keepaliveCountMax: SSH_KEEPALIVE_COUNT_MAX,
    // some SSH servers enable only keyboard-interactive (challenge-response) and disable plain password.
    // with tryKeyboard + the interaction callback on, the same password covers these hosts, avoiding "login works on the command line but auth fails in the app".
    tryKeyboard: hasPassword,
    // Remember the server on first use and warn loudly if its fingerprint changes. Never blocks.
    hostHash: "sha256",
    hostVerifier: createHostKeyVerifier({ host: input.host, port: input.port ?? 22 }),
  };
}

// the prompt text when the server explicitly asks for a one-time code or second factor. Prompt count and rounds are not evidence:
// asking Password again in the same round after a wrong password, or another module asking once more, is still just asking for the password.
const ADDITIONAL_VERIFICATION_PROMPT_PATTERN =
  /verification code|one[- ]?time|\bOTP\b|pass ?code|(?:second|two|2nd)[- ]?factor|\b(?:2FA|MFA)\b|authenticator|动态口令|动态密码/iu;

export function createKeyboardInteractiveResponder(
  password?: string,
  onAdditionalVerificationPrompt?: () => void,
) {
  return (
    name: string,
    instructions: string,
    _lang: string,
    prompts: Array<{ prompt: string; echo: boolean }>,
    finish: (responses: string[]) => void,
  ) => {
    if (!password || prompts.length === 0) {
      finish([]);
      return;
    }

    // Bug cause: a 2FA host asks for a one-time code after the password. Here only the same password is answered, so after auth fails the UI can only say
    // "check your password" and the user cannot tell second-factor auth is unsupported. The old logic took "more than one prompt or round" as evidence,
    // so a host that re-asks Password after a typo was judged as 2FA and the UI lost the password-retry entry; the counter also hung on the backend
    // lifecycle, so the first prompt round after auto-reconnect was misjudged too. Now only the prompt text counts, and the responder keeps no state.
    // still answer as before, to avoid changing the success path of hosts that "ask the same password multiple times".
    if (
      [name, instructions, ...prompts.map(({ prompt }) => prompt)].some((text) =>
        ADDITIONAL_VERIFICATION_PROMPT_PATTERN.test(text),
      )
    ) {
      onAdditionalVerificationPrompt?.();
    }
    finish(prompts.map(() => password));
  };
}

export interface NormalizeSSHConnectErrorOptions {
  /** Whether the SSH connection was already ready when the error occurred. */
  established?: boolean;
  /** Whether a keyboard-interactive prompt in this connection attempt explicitly asked for extra verification such as a one-time code. */
  additionalVerificationPrompted?: boolean;
}

export function normalizeSSHConnectError(
  error: unknown,
  options: NormalizeSSHConnectErrorOptions = {},
): Error {
  if (
    typeof error === "object" &&
    error !== null &&
    "level" in error &&
    (error as { level?: string }).level === "client-authentication"
  ) {
    if (options.additionalVerificationPrompted) {
      return Object.assign(
        new Error(
          "SSH authentication failed: the server asks for extra verification after the password (for example a one-time code), which is not supported. Sign in with a private key or an SSH agent instead",
          { cause: error },
        ),
        { code: "remote-authentication-unsupported" satisfies PublicSparkErrorCode },
      );
    }
    return authenticationError("SSH authentication failed: check the username, password or private key settings", error);
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "level" in error &&
    (error as { level?: string }).level === "client-timeout"
  ) {
    if (options.established) {
      // Bug cause: ssh2's Keepalive timeout and handshake timeout are both client-timeout, differing only in message.
      // the old logic uniformly wrote "handshake timeout", so a connection that dropped after hours was logged as a first-handshake failure. After ready,
      // only Keepalive produces client-timeout, so distinguish by connection phase instead of relying on ssh2's English message.
      return new Error(
        `SSH connection not responding: no keepalive reply from the server for about ${SSH_KEEPALIVE_TIMEOUT_MS / 1000} seconds, so the connection was dropped. Check the network or the server`,
        { cause: error },
      );
    }
    return new Error(
      `SSH handshake timed out: no SSH session was established within ${SSH_READY_TIMEOUT_MS / 1000} seconds. Check the network, the server's SSH service, or differences from your terminal's SSH config`,
    );
  }

  if (error instanceof Error) {
    // ssh2 returns different wording for different private-key formats (old/new OpenSSH, PPK).
    // matching a single string previously leaked raw low-level error text in some "missing passphrase/wrong passphrase" cases, leaving users unsure which credential to enter.
    // switched to pattern-based normalization here, mapping same-class errors stably to product-semantic hints so users can fix their input directly.
    if (isMissingPrivateKeyPassphraseMessage(error.message)) {
      return authenticationError("The SSH private key needs a passphrase: an encrypted private key was found, but no passphrase was provided", error);
    }
    if (isInvalidPrivateKeyPassphraseMessage(error.message)) {
      return authenticationError("Wrong SSH private key passphrase: the private key could not be decrypted. Check the passphrase", error);
    }
    return error;
  }

  if (typeof error === "string" && error.length > 0) {
    return new Error(error);
  }

  return new Error("SSH connection failed");
}

function authenticationError(message: string, cause: unknown): Error {
  // auth happens inside the lazily connected probe; assign the code at the boundary where an ssh2 structured reason still exists, so it is not lumped into preflight failure.
  return Object.assign(new Error(message, { cause }), {
    code: "remote-authentication-failed" satisfies PublicSparkErrorCode,
  });
}

import { describe, expect, it } from "vitest";

import {
  isNativeKeychainCredentialSpec,
  resolveAskUserQuestionClockScaleForWorker,
  resolveE2ECredentialSecret,
} from "./e2e/helpers/e2e-worker-environment.js";

describe("E2E worker environment resolution", () => {
  it("injects the accelerated clock only for the auto-resolution case", () => {
    expect(
      resolveAskUserQuestionClockScaleForWorker({
        specs: [
          "./test/e2e/conversation-session/permissions/conversation-session-ask-user-question-auto-resolution-setting.test.ts",
        ],
      }),
    ).toBe("20");
    expect(
      resolveAskUserQuestionClockScaleForWorker({
        specs: ["./test/e2e/conversation-session/editing/conversation-session-v4-edit.test.ts"],
      }),
    ).toBeUndefined();
  });

  it("preserves an explicitly requested valid clock scale", () => {
    expect(
      resolveAskUserQuestionClockScaleForWorker({
        requestedScale: "25",
        specs: [
          "./test/e2e/conversation-session/permissions/conversation-session-ask-user-question-auto-resolution-setting.test.ts",
        ],
      }),
    ).toBe("25");
  });
});

it("keeps synthetic credential tests independent from OS keychain availability", () => {
  expect(resolveE2ECredentialSecret([], undefined)).toBe("e2e-credential-storage");
  expect(resolveE2ECredentialSecret([], "custom-fixture")).toBe("custom-fixture");
  expect(
    resolveE2ECredentialSecret(
      ["/auth-config/credentials/manual-review/pending/system-credential-storage.test.ts"],
      undefined,
    ),
  ).toBeUndefined();
  // Key registration after the data-storage path switch is only meaningful on the real system library; managed keys cannot be injected either.
  expect(
    resolveE2ECredentialSecret(
      ["/auth-config/credentials/manual-review/pending/system-credential-data-root.test.ts"],
      undefined,
    ),
  ).toBeUndefined();
  // Auto-reset depends on the real system entry being lost; managed keys take precedence over the system library, and the case would never reach the reset.
  expect(
    resolveE2ECredentialSecret(
      ["/auth-config/credentials/manual-review/pending/system-credential-auto-reset.test.ts"],
      undefined,
    ),
  ).toBeUndefined();
});

it("prepares the macOS keychain link only for native credential storage specs", () => {
  const pending = "/auth-config/credentials/manual-review/pending";
  expect(isNativeKeychainCredentialSpec(`${pending}/system-credential-storage.test.ts`)).toBe(true);
  expect(isNativeKeychainCredentialSpec(`${pending}/system-credential-data-root.test.ts`)).toBe(
    true,
  );
  expect(isNativeKeychainCredentialSpec(`${pending}\\system-credential-data-root.test.ts`)).toBe(
    true,
  );
  expect(isNativeKeychainCredentialSpec(`${pending}/system-credential-auto-reset.test.ts`)).toBe(
    true,
  );
  // The owner lane uses native-API boundary stand-ins and does not touch the developer keychain.
  expect(isNativeKeychainCredentialSpec(`${pending}/system-credential-owner.test.ts`)).toBe(false);
  expect(isNativeKeychainCredentialSpec("/auth-config/login/oauth-completion-race.test.ts")).toBe(
    false,
  );
});

/** The release policy boundary; request state and async orchestration are still held by the caller. */
export const requestSecurityEditionModule = {
  id: "request-security-edition",
  requires: ["shared"],
  provides: ["request-security-edition"],
  publicEntrypoints: ["index.ts", "policy.ts", "verification-policy.ts", "contract.ts"],
} as const;

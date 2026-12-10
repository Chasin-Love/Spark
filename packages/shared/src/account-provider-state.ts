import { z } from "zod";

// The reason is sent with Account State and must share the enum with the strict protocol, to avoid the whole snapshot being rejected.
// credential-failed means credential acquisition/validation failed, and it cannot be used to assert that OAuth has become invalid.
export const accountProviderUnavailableReasonSchema = z.enum([
  "not-authenticated",
  "not-connected",
  "credential-failed",
  "not-entitled",
]);
export type AccountProviderUnavailableReason = z.infer<
  typeof accountProviderUnavailableReasonSchema
>;

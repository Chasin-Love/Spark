/** Whether interaction is needed is decided by the release policy; the failure handling for missing config is the Host's responsibility. */
export {
  requiresRequestVerification,
  requestVerificationInteractionAvailable,
  type RequestVerificationConfig,
} from "./verification-policy.js";

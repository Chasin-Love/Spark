/**
 * The E2E side reuses only the Node comparator, without WDIO globals; the runtime implementation lives in scripts/lib.
 */
export * from "../../../scripts/lib/conversation-telemetry-parity.mjs";
export { auditTelemetryFields } from "../../../scripts/lib/telemetry-field-contract.mjs";

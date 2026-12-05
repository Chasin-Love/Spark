// Provider-neutral admission-busy retry policy (private copy, fix #9).
// Any provider whose request is rejected as busy / rate-limited before the first token gets the same short retry.
// The vendor "Start Plan" codes 3008-3010 still count as busy, but no provider id is required.
export const ADMISSION_BUSY_PROVIDER_CODES = new Set(["3008", "3009", "3010"]);
const RATE_LIMITED_CODES = new Set(["model_rate_limited", "MODEL_RATE_LIMITED"]);
const RATE_LIMITED_REASONS = new Set(["rate_limited"]);
export const ADMISSION_BUSY_MAIN_TURN_RETRY_DELAYS_MS = [1_000, 2_000] as const;
export const ADMISSION_BUSY_VERIFIER_RETRY_DELAYS_MS = [1_000, 2_000] as const;
export const ADMISSION_BUSY_AUTO_RETRY_EXHAUSTED_MESSAGE =
  "The model provider is busy and automatic retry reached the maximum retry count.";

export function isAdmissionBusyFailure(error: unknown): boolean {
  for (const record of walkErrorRecords(error)) {
    const context = asRecord(record.context);
    const codes = [
      stringValue(record.providerCode),
      stringValue(context?.providerCode),
      stringValue(record.code),
      stringValue(context?.code),
    ];
    if (codes.some((code) => code !== undefined && ADMISSION_BUSY_PROVIDER_CODES.has(code))) return true;
    if (codes.some((code) => code !== undefined && RATE_LIMITED_CODES.has(code))) return true;
    const reason = stringValue(record.reason) ?? stringValue(context?.reason);
    if (reason !== undefined && RATE_LIMITED_REASONS.has(reason)) return true;
  }
  return false;
}

export function getAdmissionBusyRetryDelayMs(input: {
  error: unknown;
  providerId: string;
  state: { streamRecoveryRetryCount: number };
  turnNumber: number;
}): number | undefined {
  if (input.turnNumber <= 0) return undefined;
  if (!isAdmissionBusyFailure(input.error)) return undefined;
  return ADMISSION_BUSY_MAIN_TURN_RETRY_DELAYS_MS[input.state.streamRecoveryRetryCount];
}

export function isVerifierAdmissionBusyFailure(error: unknown, _providerId: string): boolean {
  return isAdmissionBusyFailure(error);
}

export function* walkErrorRecords(error: unknown): Generator<Record<string, unknown>> {
  let current = error;
  const seen = new WeakSet<object>();
  for (let depth = 0; depth <= 6; depth += 1) {
    const record = asRecord(current);
    if (!record) return;
    if (seen.has(record)) return;
    seen.add(record);
    yield record;
    current = record.cause;
  }
}
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object") return undefined;
  return value as Record<string, unknown>;
}
export function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

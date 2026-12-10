// The Host-side master switch for phone remote-control input prediction (ghost hint).
// Spec: docs/web-remote-control/mobile-input-prediction.md "Switch".
//
// The same judgment decides two things at once, and they must stay consistent:
// - v4 hello.capabilities.inputPrediction (the phone uses it to decide whether to initiate prediction);
// - whether conversationInputPredictionV4 is really forwarded to the CLI (when off it returns unavailable directly).

/** Environment variable name: when unset or empty the default (on) applies; "1" is on; "0" or any other value is off. */
export const REMOTE_INPUT_PREDICTION_ENV = "SPARK_REMOTE_INPUT_PREDICTION";

/**
 * Default when the environment variable is unset: on.
 * User decision (2026-10-23): input prediction is on by default on all channels; every request calls the model once, and set to "0" to turn it off.
 */
export const REMOTE_INPUT_PREDICTION_DEFAULT_ENABLED = true;

export function isRemoteInputPredictionEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const raw = env[REMOTE_INPUT_PREDICTION_ENV]?.trim();
  if (raw === undefined || raw === "") return REMOTE_INPUT_PREDICTION_DEFAULT_ENABLED;
  return raw === "1";
}

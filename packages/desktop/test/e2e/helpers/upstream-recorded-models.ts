// The upstream model used when the replay fixture was recorded; the single default source of the E2E provider model.
// Provider address, API key and model names come from environment variables: E2E_PROVIDER_BASE_URL, E2E_PROVIDER_API_KEY,
// E2E_PROVIDER_MODEL, E2E_PROVIDER_SECONDARY_MODEL (models take effect only in capture mode); replay always uses the recorded values below.
// The product's built-in model rules match thinking levels and request shapes by model ID; the fixture was recorded with these two models, so changing defaults requires re-recording it.
export const RECORDED_UPSTREAM_MODEL = "deepseek-v4-flash";
export const RECORDED_UPSTREAM_SECONDARY_MODEL = "deepseek-v4-pro";

export function resolveUpstreamModels(env: NodeJS.ProcessEnv = process.env) {
  // Fix: replay must use the model from fixture recording time. A developer's locally configured E2E_PROVIDER_MODEL for capture, if also applied to replay,
  // makes the request's model ID mismatch the fixture; model env vars take effect only in capture mode.
  const capture = env.E2E_PROVIDER_HTTP_MODE?.trim() === "capture";
  return {
    model: (capture && env.E2E_PROVIDER_MODEL?.trim()) || RECORDED_UPSTREAM_MODEL,
    secondaryModel:
      (capture && env.E2E_PROVIDER_SECONDARY_MODEL?.trim()) || RECORDED_UPSTREAM_SECONDARY_MODEL,
  };
}

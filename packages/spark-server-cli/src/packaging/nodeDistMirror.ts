/**
 * the single resolution point for the Node dist download source (within this package).
 *
 * It shares one convention and one default with the `SPARK_NODE_DIST_MIRROR` CI variable in
 * `.gitlab/ci/00-workflow.yml`, `nodeDistBase()` in `scripts/prepare-prebuilds.mjs`, and
 * `DEFAULT_MIRROR` in `scripts/cua-helper-sea-base.mjs`.
 * All four places must stay consistent - the CI variable overrides
 * the code default, and once they diverge, changing the code default changes nothing in CI.
 *
 * Both `stageCli.ts` and `scripts/prepare-prebuilds.mjs` hardcoded
 * `https://nodejs.org/dist`, which the macOS CI runner cannot reach (`UND_ERR_CONNECT_TIMEOUT`, 10s).
 * Both prepare-prebuilds and stage:remote-assets jobs
 * died on this path; day to day they only scraped through on "cache hit, no network".
 *
 * a standalone module rather than staying in stageCli.ts: the latter ends in a top-level `await main()` that executes on import,
 * so tests cannot reference it.
 */
export const DEFAULT_NODE_DIST_BASE = "https://cdn.npmmirror.com/binaries/node";

export function resolveNodeDistBase(env: NodeJS.ProcessEnv = process.env): string {
  const mirror = env.SPARK_NODE_DIST_MIRROR?.trim();
  return (mirror || DEFAULT_NODE_DIST_BASE).replace(/\/+$/u, "");
}

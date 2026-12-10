// forge-site errors: mapping from error codes to exit codes and the Agent-facing message / hint (technical plan 5.8).
// Distributed with the plugin together with forge-site.mjs, zero dependencies.

// Matches x-cli-exit-code in api/openapi.yaml.
const EXIT_BY_CODE = {
  3001: 1,
  3002: 3,
  3101: 2,
  3601: 1,
  3602: 1,
  3603: 4,
  3604: 4,
  3605: 3,
  3607: 3,
  3608: 3,
  3609: 1,
  3610: 3,
  3611: 1,
  3612: 3,
  3613: 4,
  3614: 1,
  2001: 4,
  2005: 4,
  2007: 4,
};

// The error body carries no hint text (technical plan 5.8), and the Agent-facing message / hint is generated here by code.
const MESSAGES = {
  3001: ["Invalid request", "Check the command arguments."],
  3002: [
    "Too many deployments in the last hour",
    "Wait and retry later; the limit is 10 deployments per hour.",
  ],
  // When the MaaS JWT expires, forge-server does not let it pass as free, so paying users are not downgraded (contract 0.13.0).
  3101: [
    "The coding plan sign-in has expired",
    "Ask the user to sign in again, then retry.",
  ],
  3601: ["Site not found", "Run `forge-site list` to see your sites, then pass --site <id>."],
  3602: [
    "Deployment not found",
    "Run `forge-site status` to see the latest deployment of this site.",
  ],
  3603: [
    "The deployment cannot do this in its current state",
    "Start a new deployment with `forge-site deploy`.",
  ],
  3604: [
    "The package upload is incomplete",
    "Run `forge-site deploy` again to re-upload the package.",
  ],
  3605: [
    "Account quota exceeded",
    "New deployments are paused until the next period. Tell the user that upgrading their plan raises the limits; `forge-site usage` shows the usage.",
  ],
  3607: [
    "The package is larger than 200MB",
    "Exclude build caches, source maps and dev dependencies from the stage, then deploy again.",
  ],
  3608: [
    "The current plan cannot hide the Forge badge",
    "Free plans always show the badge; tell the user to upgrade to a paid plan, then run `forge-site badge hide` again.",
  ],
  3609: ["This Forge version is too old for Sites", "Ask the user to update Forge."],
  3610: [
    "Another deployment is in progress",
    "Wait for it to finish (`forge-site status --site <siteId>`), then retry.",
  ],
  // Names and domain prefixes pass content-safety machine review on the server (contract 0.15.0); only a failing name is an error, and when the prefix fails the server replaces it with site.
  3611: [
    "The site name did not pass content review",
    "Pick a different display name (--name for a new site, `forge-site rename` for an existing one) and retry; nothing was created or renamed.",
  ],
  // After deployment goes online it passes content review (contract 0.16.0): when human review rejects the current live version the site is taken offline (offlineReason=review_rejected), and the user cannot set it back online by themselves.
  3612: [
    "The live version of this site was rejected by content review",
    "The site was taken offline and can't be brought back online with this version. Change the content and deploy again; a successful deploy puts the site back online.",
  ],
  // Access stats query RUM logs on the spot (contract 0.19.0): query failed, timed out or queue full.
  3613: ["Visit analytics are unavailable right now", "Retry in a minute."],
  // When changing the domain prefix the prefix passes content-safety machine review, and on failure it is not changed (contract 0.19.0, unlike replacing with site when creating a site).
  3614: [
    "The domain prefix did not pass content review",
    "Pick a different prefix and retry; the domain was not changed.",
  ],
  2001: ["Sites service error", "Retry later."],
  2005: ["Sites storage error", "Retry later."],
  2007: ["Sites upstream error", "Retry later."],
};

export class CliError extends Error {
  constructor(code, message, hint, exitCode, data) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.exitCode = exitCode;
    this.data = data;
  }
}

export function apiError(status, body) {
  if (status === 401) {
    return new CliError(
      "UNAUTHENTICATED",
      "The Sites credentials were rejected",
      "Ask the user to sign in again (or start a new session), then retry once.",
      2,
    );
  }
  const code = body?.code;
  const [message, hint] = MESSAGES[code] ?? [`Sites API error (HTTP ${status})`, "Retry later."];
  return new CliError(code ?? `HTTP_${status}`, message, hint, EXIT_BY_CODE[code] ?? 4, body?.data);
}

export function localError(code, message, hint) {
  return new CliError(code, message, hint, 1);
}

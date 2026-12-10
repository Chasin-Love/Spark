export const CODING_PLAN_TEAM_MOCK_BASE_URL_ENV = "SPARK_CODING_PLAN_TEAM_MOCK_BASE_URL";
export const CODING_PLAN_UPGRADE_MOCK_BASE_URL_ENV = "SPARK_CODING_PLAN_UPGRADE_MOCK_BASE_URL";

type MutableEnvironment = Record<string, string | undefined>;

export function isOffPeakTeamPlanSpec(specs: readonly string[]) {
  return specs.some((spec) => spec.endsWith("conversation-session-off-peak-team-plan.test.ts"));
}

const CODING_PLAN_COMMON_ENV_KEYS = [
  "SPARK_BASE_URL",
  "SPARK_ENDPOINT_ORIGIN",
  "SPARK_TEST_BASE_URL",
  "BIGMODEL_API_BASE_URL",
  "SPARK_E2E_CODING_PLAN_MOCK_URL",
] as const;

const CODING_PLAN_TEAM_SPEC_MARKERS = [
  "conversation-session-toolsearch",
  // The Native MCP regression uses a simulated plan login state, so the account control plane must likewise stay local.
  "conversation-session-mcp-async-startup-wait.test.ts",
  "conversation-session-tool-discovery-card.test.ts",
  // Remote navigation acceptance does not depend on online announcements; isolate the account control plane, keeping marketing popups from covering the connection interaction.
  "conversation-session-rpn-project-navigation.test.ts",
  "conversation-session-ssh-disconnect-experience.test.ts",
  "conversation-session-ssh-remote-cold-reconnect.test.ts",
  "conversation-session-r3-mixed-entries.test.ts",
  "conversation-session-r3-mobile.test.ts",
  // The remote Composer switches back to an effective plan: the local machine and the container (via an SSH reverse tunnel) share the same account mock.
  "conversation-session-remote-composer-plan-reselect.test.ts",
  "conversation-session-remote-composer-plan-switch-wait-provisioning.test.ts",
  // Accessing the online account API with a simulated login state triggers a 401 popup, covering the Logo's real hover and screenshot.
  "settings-ui-polish.test.ts",
  "settings-ui-polish-ssh.test.ts",
  "side-pane-tabs-responsive-interactions.test.ts",
  "conversation-session-share-tool-presentation.test.ts",
  // The publish entry requires login; missing this case seeds an anonymous account, and even the share button cannot show.
  "conversation-session-share-publish-import.test.ts",
  // The share popup tests only Desktop interactions; account and plan bypass requests must stay local.
  "conversation-session-share-popover.test.ts",
  "conversation-session-start-plan-independent.test.ts",
  // The creation telemetry regression reuses the local account control plane, keeping init/send from reaching the real plan and login services.
  "conversation-session-create-telemetry.test.ts",
  "conversation-session-automation-run-title-stable.test.ts",
  "coding-plan-team-usage.test.ts",
  "coding-plan-entitlement-presentation.test.ts",
  "provider-family-responsive.test.ts",
  "provider-builtin-refresh-failure.test.ts",
  // The domestic new-account Start case needs both the Start balance and the profile to land on the isolated account control plane.
  "start-plan-cn-unlinked-login.test.ts",
  // The store login-area case seeds bigmodel / zai / zai_cn synthetic logins in turn; account bypass requests must stay local,
  // otherwise an online 401 pops the login-expired dialog and covers the store.
  "plugin-store-login-region.test.ts",
  // Bugfix: the case that refreshes the sub-agent catalog after login shares the team mock with the plan usage case.
  // Extracting the spec decision must keep this entry, otherwise a solo-run worker lacks the mock before the business assertion.
  "subagent-coding-plan-login-catalog-stale.test.ts",
  "conversation-session-model-provider-restart-recovery.test.ts",
  "conversation-session-model-provider-settings-transition.test.ts",
  "conversation-session-model-provider-effective-selection.test.ts",
  // The draft model migration's account plan branch needs an activated personal/team plan and injectable client/configs.
  "conversation-session-draft-model-migration-account-plan.test.ts",
  "conversation-session-worker-effective-selection.test.ts",
  "highspeed-owner-compat.test.ts",
  "highspeed-owner-ui-race.test.ts",
  "conversation-session-model-provider-turbo-recovery.test.ts",
  "conversation-session-model-provider-turbo-switch.test.ts",
  // The Highspeed draw case judges eligibility by Coding Plan entitlement; without the team mock the draw entry is not exposed.
  "conversation-session-highspeed-card.test.ts",
  "conversation-session-highspeed-card-draw-timeout.test.ts",
  "conversation-session-highspeed-card-draw-miss.test.ts",
  // The creation-stage fallback case also depends on the same Team entitlement; a missing config makes the fake account hit the real control plane,
  // and the login-expired popup covers the workspace before the Highspeed assertion.
  "conversation-session-highspeed-card-fallback-unlocks-model.test.ts",
  "conversation-session-highspeed-card-admission-retains-draft.test.ts",
  "conversation-session-highspeed-queue-edit.test.ts",
  "conversation-session-model-provider-plan-surface.test.ts",
  // Bug cause: consecutive model-switch replay also seeded a simulated login state; with the control plane not isolated, an online 401
  // triggers the login-expired popup, covering the second round's model menu and failing for reasons unrelated to model switching.
  "conversation-session-active-model-context.test.ts",
  // Project token offline recovery needs the team account control plane's re-auth fault switch and the default plan data plane reply.
  "conversation-session-project-token-network-retry.test.ts",
  "conversation-session-off-peak-team-plan.test.ts",
  // Bug cause: with only the ticket gateway mock and no account control plane, the current Registry correctly decides there is no off-peak
  // model, so OffPeakCreate is not exposed. Reuse the normal account resolution prerequisite; do not stuff a static list into the product.
  "conversation-session-offpeak-create.test.ts",
  "conversation-session-offpeak-create-existing-session.test.ts",
  "conversation-session-offpeak-subagent-model-inheritance.test.ts",
  "conversation-session-off-peak-invalid-ticket.test.ts",
  "off-peak-create-manage.test.ts",
  // The home layout and the quota gate also depend on the Registry's account model facts, which the ticket gateway does not provide.
  "off-peak-automations-home-layout.test.ts",
  "off-peak-limit-pre-gate.test.ts",
] as const;

export function shouldPrepareCodingPlanTeamMock(specs: readonly string[]) {
  return specs.some((spec) => {
    const normalized = spec.replaceAll("\\", "/").replace(/^\.\//u, "");
    return (
      // The scenario glob is not yet expanded in the launcher, so the shared mock must start early; each worker still decides per case whether to use it.
      (/^test\/e2e\/(?:\*\*\/|conversation-session\/|settings\/providers\/|automations\/|coding-plan\/|ui-shell\/)/u.test(
        normalized,
      ) &&
        /[*?[{]/u.test(normalized)) ||
      CODING_PLAN_TEAM_SPEC_MARKERS.some((marker) => normalized.includes(marker))
    );
  });
}

export function applyCodingPlanTeamMockEnv(environment: MutableEnvironment, baseUrl: string) {
  environment[CODING_PLAN_TEAM_MOCK_BASE_URL_ENV] = baseUrl;
  environment.SPARK_ENV = "test";
  for (const key of CODING_PLAN_COMMON_ENV_KEYS) {
    environment[key] = baseUrl;
  }
  environment.SPARK_BIGMODEL_USAGE_QUOTA_URL = `${baseUrl}/api/monitor/usage/quota/limit`;
  environment.BIGMODEL_USAGE_QUOTA_URL = `${baseUrl}/api/monitor/usage/quota/limit`;
}

/**
 * Bug cause: the team mock only took over the Spark / BigModel control planes, and with SPARK_ENV=test the Z.ai channel's business requests
 * (project token, plan, re-auth) still hit the real test business domain with the synthetic token. CI machines can reach it, and the rejected 401 hits
 * the "current credential request" path and clears the login state, so cold start pops "login expired" (PLM-REGION-001 reproduced on macOS / Windows;
 * task containers cannot reach that domain and only get a network error, so Linux local was always green).
 * Fix: cases seeding a zai synthetic login also point the Z.ai business domain at the same team mock; the mock returns 404 for uncovered paths,
 * which is not treated as login invalidation. It must be written into the worker environment before Electron starts: the app is launched by ChromeDriver,
 * and changing process.env inside the case cannot reach the cold-started app. Applies only to listed cases, avoiding changing other cases' business domains.
 */
const ZAI_BUSINESS_TEAM_MOCK_SPEC_MARKERS = ["plugin-store-login-region.test.ts"] as const;

export function applyZaiBusinessTeamMockEnv(
  environment: MutableEnvironment,
  baseUrl: string,
  specs: readonly string[],
) {
  const owned = {
    ZAI_BUSINESS_BASE_URL: baseUrl,
    ZAI_BUSINESS_LOGIN_URL: `${baseUrl}/api/auth/z/login`,
    ZAI_OAUTH_USERINFO_URL: `${baseUrl}/api/oauth/userinfo`,
  };
  const needed = specs.some((spec) =>
    ZAI_BUSINESS_TEAM_MOCK_SPEC_MARKERS.some((marker) =>
      spec.replaceAll("\\", "/").includes(marker),
    ),
  );
  for (const [key, value] of Object.entries(owned)) {
    if (needed) environment[key] = value;
    else if (environment[key] === value) delete environment[key];
  }
}

export function clearCodingPlanTeamMockEnv(environment: MutableEnvironment, baseUrl: string) {
  clearOwnedEnvironmentValues(environment, baseUrl, [
    ...CODING_PLAN_COMMON_ENV_KEYS,
    "SPARK_BIGMODEL_USAGE_QUOTA_URL",
    "BIGMODEL_USAGE_QUOTA_URL",
  ]);
  if (environment[CODING_PLAN_TEAM_MOCK_BASE_URL_ENV] === baseUrl) {
    delete environment[CODING_PLAN_TEAM_MOCK_BASE_URL_ENV];
  }
}

export function applyCodingPlanUpgradeMockEnv(environment: MutableEnvironment, baseUrl: string) {
  environment[CODING_PLAN_UPGRADE_MOCK_BASE_URL_ENV] = baseUrl;
  for (const key of CODING_PLAN_COMMON_ENV_KEYS) {
    environment[key] = baseUrl;
  }
  environment.BIGMODEL_TEST_API_BASE_URL = baseUrl;
  environment.VITE_CODING_PLAN_WEBVIEW_ORIGIN = baseUrl;
  environment.ZAI_BUSINESS_BASE_URL = baseUrl;
}

export function shouldReuseDesktopE2EBuild(environment: MutableEnvironment): boolean {
  // A child shard's dynamic port lands after the parent build; the build decision and the source evidence must share this criterion.
  return (
    environment.SPARK_E2E_SKIP_BUILD === "1" &&
    !environment[CODING_PLAN_UPGRADE_MOCK_BASE_URL_ENV]?.trim()
  );
}

export function clearCodingPlanUpgradeMockEnv(environment: MutableEnvironment, baseUrl: string) {
  clearOwnedEnvironmentValues(environment, baseUrl, [
    ...CODING_PLAN_COMMON_ENV_KEYS,
    "BIGMODEL_TEST_API_BASE_URL",
    "VITE_CODING_PLAN_WEBVIEW_ORIGIN",
    "ZAI_BUSINESS_BASE_URL",
  ]);
  if (environment[CODING_PLAN_UPGRADE_MOCK_BASE_URL_ENV] === baseUrl) {
    delete environment[CODING_PLAN_UPGRADE_MOCK_BASE_URL_ENV];
  }
}

function clearOwnedEnvironmentValues(
  environment: MutableEnvironment,
  baseUrl: string,
  keys: readonly string[],
) {
  const ownedValues = new Set([baseUrl, `${baseUrl}/api/monitor/usage/quota/limit`]);
  for (const key of keys) {
    if (ownedValues.has(environment[key] ?? "")) {
      delete environment[key];
    }
  }
}

import { DatabaseSync } from "node:sqlite";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  BUILTIN_MODEL_PROVIDER_IDS,
  BUILTIN_PROVIDER_TEMPLATE_IDS,
  SPARK_AGENT_PROVIDER,
  encodeCustomModelValue,
  onboardingRecordFileSchema,
  type ProviderFamilyConnectionSelection,
} from "@spark/shared";
import { TID_CHAT_MODEL_SELECT_TRIGGER, TID_V4_MODEL_CONFIG } from "@spark/shared/test-ids";
import { getE2EAppDataPaths } from "./desktop-app.js";
import { getUpstreamApiKey } from "./upstream-provider.js";
import { waitForSqliteTable } from "./e2e-sqlite-readiness.js";
import { resolveSeededReplayBaseUrl } from "./custom-openai-provider-store.js";
import {
  restartIntoWorkspacePreservingProfile as restartIntoWorkspacePreservingProfileFixture,
  restartIntoWorkspaceRestoringPreferences,
  type ModelProviderRestartOptions,
} from "./model-provider-restart-runtime.js";
import {
  seedPersonalProviderConfig,
  type PersonalProviderConfigSeed,
  type SeedReplayProviderModel,
} from "./model-provider-restart-config.js";
import { getV4DraftThoughtState } from "./v4-conversation.js";
import { skipOccupationOnboardingIfPresent } from "./occupation-onboarding.js";

const paths = getE2EAppDataPaths();
const SETTINGS_FILE = join(paths.appDataDir, "setting.json");
const CREDENTIALS_FILE = paths.credentialsFile;
// The device-level onboarding record follows dataBaseDir, i.e. appDataDir under the E2E isolated HOME.
const ONBOARDING_RECORD_FILE = join(paths.appDataDir, "onboarding-record.json");
const BIGMODEL_E2E_USER_ID = "bigmodel-e2e-user";
async function currentComposerRecentKey(): Promise<string> {
  return browser.execute((workspacePath) => {
    // A first draft may have no navigation cache yet; read the current draft owner directly, never using an old workspace key or guessing the project.
    const state = (
      window as Window & {
        __zcodeSessionStoreE2E?: {
          getState(): { workspaces: Record<string, { draftProjectId?: string | null }> };
        };
      }
    ).__zcodeSessionStoreE2E?.getState().workspaces[workspacePath];
    if (!state) throw new Error(`当前工作区草稿状态未就绪: ${workspacePath}`);
    return `spark-composer-recent:v2:${JSON.stringify(["desktop", "local", state.draftProjectId ?? null])}`;
  }, paths.workspace);
}

export { seedTurboAgentStartupModel } from "./model-provider-restart-runtime.js";

export const E2E_BIGMODEL_PLAN_PROVIDER_ID = BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan;
export const E2E_BIGMODEL_START_PROVIDER_ID = BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan;
export const E2E_BIGMODEL_API_PROVIDER_ID = BUILTIN_PROVIDER_TEMPLATE_IDS.bigmodel;
export const E2E_PLAN_FIRST_MODEL = "GLM-5.3";
export const E2E_PLAN_DEFAULT_MODEL = "GLM-5.2";
export const E2E_PLAN_NON_DEFAULT_MODEL = "GLM-5.3-Flash";
export const E2E_PLAN_TURBO_MODEL = "GLM-5-Turbo";

export async function seedBigModelConnectionSelection(
  selection: ProviderFamilyConnectionSelection,
) {
  await writeJsonPatch(SETTINGS_FILE, {
    providerFamilyConnectionSelections: {
      bigmodel: selection,
    },
    providerFamilyDomain: "bigmodel",
    providerFamilyDomainMigrated: true,
  });
}

/** Turn off the "体验套餐有可用额度" (trial plan has available quota) pre-submit recommendation, for cases that do not verify that recommendation. */
export async function seedStartPlanRecommendationDismissed() {
  await writeJsonPatch(SETTINGS_FILE, { startPlanRecommendationDismissed: true });
}

export async function readBigModelConnectionSelection(): Promise<
  ProviderFamilyConnectionSelection | undefined
> {
  const settings = await readJson(SETTINGS_FILE);
  const selections = settings.providerFamilyConnectionSelections;
  if (!selections || typeof selections !== "object" || Array.isArray(selections)) {
    return undefined;
  }
  return (selections as { bigmodel?: ProviderFamilyConnectionSelection }).bigmodel;
}

/**
 * Fix reason: wdio's default login identity is zcode-e2e-user and the onboarding record belongs only to it; after the seeded BigModel OAuth
 * switches to bigmodel-e2e-user, the product pops the career onboarding late, after the workspace is ready, judging by "the new identity has not answered onboarding",
 * covering the Provider/model menus (Windows CI's HS-E2E, I29, SIP, R95C all stopped at the onboarding page).
 * These cases do not verify onboarding, so when seeding the identity, also write this identity's "onboarding closed" eligibility decision, equivalent to a real user
 * having closed onboarding; when the file already exists, keep its deviceMid and other identities' records.
 */
async function seedOnboardingDismissedFor(userId: string) {
  const current = await readJson(ONBOARDING_RECORD_FILE);
  const entries = Array.isArray(current.entries) ? current.entries : [];
  const decisions = (Array.isArray(current.decisions) ? current.decisions : []).filter(
    (decision) => (decision as { userId?: unknown }).userId !== userId,
  );
  const record = onboardingRecordFileSchema.parse({
    version: 2,
    deviceMid: typeof current.deviceMid === "string" ? current.deviceMid : "zcode-e2e-device",
    entries,
    decisions: [
      ...decisions,
      {
        userId,
        status: "dismissed",
        reason: "user_closed",
        decidedAt: new Date().toISOString(),
      },
    ],
  });
  await mkdir(dirname(ONBOARDING_RECORD_FILE), { recursive: true });
  await writeFile(ONBOARDING_RECORD_FILE, JSON.stringify(record, null, 2), "utf-8");
}

export async function seedBigModelOAuthCredential() {
  await seedOnboardingDismissedFor(BIGMODEL_E2E_USER_ID);
  await writeJsonPatch(CREDENTIALS_FILE, {
    "oauth:active_provider": "bigmodel",
    "oauth:bigmodel:access_token": "e2e-bigmodel-oauth-token",
    "oauth:bigmodel:user_info": JSON.stringify({
      displayName: "BigModel E2E",
      id: BIGMODEL_E2E_USER_ID,
      username: "bigmodel-e2e-user",
    }),
  });
}

/**
 * After restarting with the seeded BigModel identity, wait for that identity's career onboarding decision to settle; when onboarding is needed, skip it through the real UI.
 * Fix reason: when settings already hold a career, the main UI renders before the decision; a new identity has neither an onboarding record nor local tasks,
 * so the decision returns "onboarding needed" a bit later and the onboarding page covers the whole main UI. On Windows the main UI is ready earlier than the decision result,
 * and then the model selector cannot be clicked. The decision settling has only two facts: the onboarding page appeared, or the local onboarding record already holds the identity
 * (answered, closed, or existing user). Main UI visible cannot be treated as ready, and no fixed wait may guess the timing.
 */
export async function settleBigModelIdentityOnboarding() {
  await browser.waitUntil(
    async () =>
      (await $('[data-testid="onboarding-page"]').isExisting()) ||
      (await hasOnboardingIdentityRecord(BIGMODEL_E2E_USER_ID)),
    { timeout: 30_000, timeoutMsg: "BigModel 身份的职业引导判定没有落定" },
  );
  await skipOccupationOnboardingIfPresent();
}

async function hasOnboardingIdentityRecord(userId: string): Promise<boolean> {
  let raw: string;
  try {
    raw = await readFile(ONBOARDING_RECORD_FILE, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  const record = JSON.parse(raw) as {
    entries?: { userId?: string | null }[];
    decisions?: { userId?: string | null }[];
  };
  return [...(record.entries ?? []), ...(record.decisions ?? [])].some(
    (item) => item.userId === userId,
  );
}

/** Fill in the login JWT for E2E that needs Highspeed gateway auth. */
export async function seedHighspeedLoginCredential() {
  await writeJsonPatch(CREDENTIALS_FILE, {
    zcodejwttoken: "e2e-highspeed-zcode-jwt",
  });
}

/**
 * Fill in the spark JWT for E2E that needs to actually enter the BigModel Start Plan.
 *
 * Start Plan and the personal Coding Plan share the OAuth user identity, but request authorization reads
 * `sparkjwttoken`; seeding only the business access token makes the menu judge Start Plan as unauthenticated.
 */
export async function seedBigModelStartPlanCredential() {
  await seedOnboardingDismissedFor(BIGMODEL_E2E_USER_ID);
  await writeJsonPatch(CREDENTIALS_FILE, {
    "oauth:active_provider": "bigmodel",
    "oauth:bigmodel:access_token": "e2e-bigmodel-oauth-token",
    "oauth:bigmodel:user_info": JSON.stringify({
      displayName: "BigModel E2E",
      id: BIGMODEL_E2E_USER_ID,
      username: "bigmodel-e2e-user",
    }),
    zcodejwttoken: "e2e-bigmodel-start-plan-jwt",
  });
}

export async function seedReplayProvider(params: {
  apiFormat?: PersonalProviderConfigSeed["apiFormat"];
  apiKey?: string;
  baseURL?: string;
  enabled?: boolean;
  id: string;
  models: readonly SeedReplayProviderModel[];
  name: string;
  templateId?: string;
}) {
  const baseURL = params.baseURL ?? (await resolveSeededReplayBaseUrl());
  if (!baseURL) {
    throw new Error("没有可用 replay Base URL，无法 seed model provider restart case");
  }
  const provider: PersonalProviderConfigSeed = {
    id: params.id,
    label: params.name,
    ...(params.templateId ? { templateId: params.templateId } : {}),
    // The built-in account provider's model rules match by anthropic-messages; if the connection config is overridden with the OpenAI Chat Completions
    // format, the GLM builtin model rules do not hit, and the model gets filtered out of the Registry
    // for lacking complete option/properties, so the UI menu never shows that plan's models.
    apiFormat:
      params.apiFormat ??
      (params.id.startsWith("account:") ? "anthropic-messages" : "openai-chat-completions"),
    apiKey: params.apiKey ?? getUpstreamApiKey(),
    baseURL,
    enabled: params.enabled ?? true,
    models: params.models.map((input) =>
      typeof input === "string"
        ? { id: input }
        : {
            contextWindow: input.contextWindow,
            id: input.id,
            maxOutputTokens: input.maxOutputTokens ?? input.limit?.output,
            // Keep the scenario-declared tiers, avoiding rejecting saved high/max preferences after falling back to disabled.
            reasoningLevel: input.reasoningLevel,
          },
    ),
  };
  await seedPersonalProviderConfig(paths.configFile, provider);
}

export async function seedPersistedModelSelection(params: {
  modelId: string;
  providerId: string;
  reasoningLevel: string;
}) {
  const key = await currentComposerRecentKey();
  await browser.execute(
    (recentKey, selection, appProvider) => {
      const previous = JSON.parse(window.localStorage.getItem(recentKey) ?? "{}");
      window.localStorage.setItem(
        recentKey,
        JSON.stringify({
          ...previous,
          modelSelection: {
            providerId: selection.providerId,
            modelId: selection.modelId,
            options: { reasoningLevel: selection.reasoningLevel },
          },
        }),
      );
      window.localStorage.setItem("spark-last-agent-provider", appProvider);
    },
    key,
    params,
    SPARK_AGENT_PROVIDER,
  );
}

export async function readLastSelectedAgentConfig() {
  const key = await currentComposerRecentKey();
  return await browser.execute((recentKey) => {
    const raw = window.localStorage.getItem(recentKey);
    if (!raw) return null;
    const recent: unknown = JSON.parse(raw);
    // Recent was extended to save model and permission side by side; restart assertions stay compatible with the old model-only seed.
    const record = recent && typeof recent === "object" && !Array.isArray(recent) ? recent : null;
    const selection =
      record && "modelSelection" in record ? record.modelSelection : (record ?? recent);
    const candidate =
      selection && typeof selection === "object" && !Array.isArray(selection)
        ? (selection as {
            providerId?: unknown;
            modelId?: unknown;
            options?: { reasoningLevel?: unknown };
          })
        : null;
    if (
      !candidate ||
      typeof candidate.providerId !== "string" ||
      typeof candidate.modelId !== "string" ||
      candidate.providerId.length === 0 ||
      candidate.modelId.length === 0
    ) {
      return null;
    }
    return {
      schemaVersion: 1,
      model: `${candidate.providerId}/${candidate.modelId}`,
      thoughtLevel: candidate.options?.reasoningLevel ?? null,
    };
  }, key);
}

export async function waitForLastSelectedAgentConfig(params: {
  model: string;
  thoughtLevel: string;
}) {
  let latest: Awaited<ReturnType<typeof readLastSelectedAgentConfig>> = null;
  try {
    await browser.waitUntil(
      async () => {
        latest = await readLastSelectedAgentConfig();
        return Boolean(
          latest?.model.includes(params.model) && latest.thoughtLevel === params.thoughtLevel,
        );
      },
      {
        timeout: 30000,
        timeoutMsg: `last-selected 配置没有收敛到 ${params.model}/${params.thoughtLevel}`,
      },
    );
  } catch {
    const storedAgentPreferences = await browser.execute(() =>
      Object.fromEntries(
        Object.entries(window.localStorage).filter(([key]) => key.startsWith("zcode-last-agent-")),
      ),
    );
    throw new Error(
      `last-selected 配置没有收敛到 ${params.model}/${params.thoughtLevel}，实际值：${JSON.stringify(latest)}，全部偏好：${JSON.stringify(storedAgentPreferences)}`,
    );
  }
  return latest;
}

export async function seedGlobalAgentReasoningLevel(thoughtLevel: string) {
  const databasePath = join(paths.storageRoot, "cli", "db", "db.sqlite");
  // Bug root cause: workspace UI ready does not mean Agent DB migration ready; opening the writable DB directly
  // reports unable to open when the parent directory is not yet created, and may even pre-create an empty database missing the schema.
  await waitForSqliteTable(databasePath, "local_setting");
  const db = new DatabaseSync(databasePath);
  const now = Date.now();
  try {
    db.exec("pragma busy_timeout = 5000");
    // Bug root cause: within one spec, the Agent SQLite keeps the previous explicit thought across cases,
    // and seeding only renderer localStorage cannot isolate cross-model defaults. Here the Agent-side prerequisite state is pinned,
    // avoiding I39's GLM high leaking into I42, so the case truly verifies Turbo enabled -> GLM default.
    db.prepare(`
      insert into local_setting (
        scope, scope_id, namespace, key, value, schema_version, time_created, time_updated
      ) values (?, ?, ?, ?, ?, ?, ?, ?)
      on conflict(scope, scope_id, namespace, key) do update set
        value = excluded.value,
        schema_version = excluded.schema_version,
        time_updated = excluded.time_updated
    `).run(
      "user",
      "default",
      "model",
      "reasoningLevel",
      JSON.stringify({ level: thoughtLevel }),
      1,
      now,
      now,
    );
  } finally {
    db.close();
  }
}

export async function waitForDraftThoughtLevelState(params: {
  current: string;
  values: readonly string[];
  timeoutMsg?: string;
}) {
  let latest: Awaited<ReturnType<typeof getV4DraftThoughtState>> | null = null;
  await browser.waitUntil(
    async () => {
      // Bugfix: the legacy workspace directory may still belong to the previous model; the current value and capability set are read from the V4
      // current model projection first, avoiding misjudging Turbo's two states as the old model's off/high/max.
      latest = await getV4DraftThoughtState(paths.workspace);
      const actualValues = [...latest.values].sort();
      const expectedValues = [...params.values].sort();
      return (
        latest.current === params.current &&
        JSON.stringify(actualValues) === JSON.stringify(expectedValues)
      );
    },
    {
      timeout: 30000,
      timeoutMsg: params.timeoutMsg ?? `draft thought 没有收敛到 ${params.current}`,
    },
  );
  return latest;
}

export async function waitForV4DraftModelConfig(params: { model: string; thought: string }) {
  let latest: { model: string | null; thought: string | null } | null = null;
  await browser.waitUntil(
    async () => {
      latest = await browser.execute((configTestId) => {
        const config = document.querySelector<HTMLElement>(`[data-testid="${configTestId}"]`);
        return {
          model: config?.dataset.model?.trim() || null,
          thought: config?.dataset.thought?.trim() || null,
        };
      }, TID_V4_MODEL_CONFIG);
      const modelMatches =
        latest.model === params.model || latest.model?.endsWith(`/${params.model}`) === true;
      return modelMatches && latest.thought === params.thought;
    },
    {
      timeout: 30000,
      timeoutMsg: `V4 draft 配置没有收敛到 ${params.model}/${params.thought}`,
    },
  );
  return latest;
}

export async function waitForPlanModelIoRequest(expectedText: string) {
  const debugDir = join(paths.homeDir, ".spark", "cli", "debug");
  let matched: { model?: string; thinking?: { type?: string } } | null = null;
  await browser.waitUntil(
    async () => {
      const files = await readdir(debugDir).catch(() => []);
      for (const file of files.filter(
        (item) => item.startsWith("model-io-") && item.endsWith(".jsonl"),
      )) {
        const content = await readFile(join(debugDir, file), "utf-8").catch(() => "");
        for (const line of content.split("\n")) {
          if (!line.includes(expectedText)) continue;
          try {
            const record = JSON.parse(line) as {
              querySource?: string;
              request?: { body?: { model?: string; thinking?: { type?: string } } };
            };
            if (record.querySource === "main_turn" && record.request?.body) {
              matched = record.request.body;
              return true;
            }
          } catch {
            // A half line may be read while model IO is appending; retry in the next round.
          }
        }
      }
      return false;
    },
    { timeout: 30000, timeoutMsg: `没有找到 Plan model IO 请求: ${expectedText}` },
  );
  return matched as { model?: string; thinking?: { type?: string } } | null;
}

export async function restartIntoWorkspace(options: ModelProviderRestartOptions = {}) {
  await restartIntoWorkspaceRestoringPreferences(paths.workspace, options);
}

export async function restartIntoWorkspacePreservingProfile() {
  await restartIntoWorkspacePreservingProfileFixture(paths.workspace);
}

export async function waitForSelectedModel(providerId: string, modelId: string) {
  const expected = encodeCustomModelValue(providerId, modelId);
  const recentKey = await currentComposerRecentKey();
  let actual: string | null = null;
  let storedConfig: string | null = null;
  try {
    await browser.waitUntil(
      async () => {
        const snapshot = await browser.execute(
          (value, triggerTestId, key) => {
            const trigger = document.querySelector<HTMLElement>(`[data-testid="${triggerTestId}"]`);
            return {
              actual: trigger?.dataset.modelCurrentValue ?? null,
              matched: trigger?.dataset.modelCurrentValue === value,
              storedConfig: window.localStorage.getItem(key),
            };
          },
          expected,
          TID_CHAT_MODEL_SELECT_TRIGGER,
          recentKey,
        );
        actual = snapshot.actual;
        storedConfig = snapshot.storedConfig;
        return snapshot.matched;
      },
      {
        timeout: 30000,
        timeoutMsg: `toolbar 没有选择 ${expected}`,
      },
    );
  } catch (error) {
    throw new Error(
      `toolbar 没有选择 ${expected}，actual=${actual}，storedConfig=${storedConfig}`,
      { cause: error },
    );
  }
}

async function writeJsonPatch(file: string, patch: Record<string, unknown>) {
  const current = await readJson(file);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ ...current, ...patch }, null, 2), "utf-8");
}

async function readJson(file: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await readFile(file, "utf-8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

import { create } from "zustand";
import {
  normalizeAgentProviderToSparkAgent,
  SPARK_AGENT_PROVIDER,
  type SparkProvider,
  type SkillSummary,
  type SkillsCapability,
} from "@spark/shared";
import type { ISkillsService } from "@spark/services";
import { shouldExposeE2EStoreBridge } from "@/lib/e2eStoreBridge.js";
import { logger } from "@/logger.js";
import { getServiceAuthorityId } from "@/store/serviceAuthorityKey.js";

interface SkillStoreState {
  workspacePath: string | null;
  workspaceIdentity: string | null;
  loadedWorkspacePath: string | null;
  loadedWorkspaceIdentity: string | null;
  provider: SparkProvider;
  loadedProvider: SparkProvider | null;
  skills: SkillSummary[];
  capability: SkillsCapability | null;
  loading: boolean;
  error: string | null;
  initialize: (
    workspacePath: string,
    providerOrSkillsService: SparkProvider | ISkillsService,
    maybeSkillsService?: ISkillsService,
    workspaceIdentity?: string,
  ) => Promise<void>;
  refresh: (skillsService: ISkillsService, workspaceIdentity?: string) => Promise<void>;
  setEnabled: (
    skillId: string,
    providerOrEnabled: SparkProvider | boolean,
    scopeOrSkillsService: SkillSummary["scope"] | ISkillsService,
    enabledOrSkillsService?: boolean | ISkillsService,
    maybeSkillsService?: ISkillsService,
    workspaceIdentity?: string,
  ) => Promise<void>;
}

const inFlightSkillLoads = new Map<string, ReturnType<ISkillsService["list"]>>();
let activeSkillProjectionKey: string | null = null;
let loadedSkillServiceAuthorityId: number | null = null;
function getSkillLoadKey(
  workspacePath: string,
  provider: SparkProvider,
  skillsService: ISkillsService,
  workspaceIdentity?: string,
): string {
  return `${getServiceAuthorityId(skillsService)}::${workspaceIdentity?.trim() || workspacePath}::${provider}`;
}

function loadSkillsOnce(
  workspacePath: string,
  provider: SparkProvider,
  skillsService: ISkillsService,
  workspaceIdentity?: string,
  options: { bypassCache?: boolean } = {},
): ReturnType<ISkillsService["list"]> {
  const key = getSkillLoadKey(workspacePath, provider, skillsService, workspaceIdentity);
  if (!options.bypassCache) {
    const current = inFlightSkillLoads.get(key);
    if (current) {
      return current;
    }
  }
  // After copying/removing a skill to the common directory, refresh must get the latest result.
  // If an in-flight Promise were reused it would return the old scan result, so chat mention would not see the newly added skill.
  const request = skillsService.list({ workspacePath, workspaceIdentity, provider }).finally(() => {
    // Clean up only when it is itself the currently active in-flight, to avoid overwriting other concurrent requests.
    if (inFlightSkillLoads.get(key) === request) {
      inFlightSkillLoads.delete(key);
    }
  });
  inFlightSkillLoads.set(key, request);
  return request;
}

export const useSkillStore = create<SkillStoreState>((set, get) => ({
  workspacePath: null,
  workspaceIdentity: null,
  loadedWorkspacePath: null,
  loadedWorkspaceIdentity: null,
  provider: SPARK_AGENT_PROVIDER,
  loadedProvider: null,
  skills: [],
  capability: null,
  loading: false,
  error: null,
  async initialize(
    workspacePath: string,
    providerOrSkillsService: SparkProvider | ISkillsService,
    maybeSkillsService?: ISkillsService,
    workspaceIdentity?: string,
  ) {
    const currentState = get();
    const hasProvider = typeof providerOrSkillsService === "string";
    const provider = normalizeAgentProviderToSparkAgent(
      hasProvider ? providerOrSkillsService : SPARK_AGENT_PROVIDER,
    );
    const skillsService = hasProvider ? maybeSkillsService : providerOrSkillsService;
    const normalizedWorkspaceIdentity = workspaceIdentity?.trim() || null;
    if (!skillsService) {
      set({
        workspacePath,
        workspaceIdentity: normalizedWorkspaceIdentity,
        provider,
        loading: false,
        error: "skillsService is required",
        loadedWorkspacePath: workspacePath,
        loadedWorkspaceIdentity: normalizedWorkspaceIdentity,
        loadedProvider: provider,
      });
      return;
    }
    const serviceAuthorityId = getServiceAuthorityId(skillsService);
    const projectionKey = `${serviceAuthorityId}::${normalizedWorkspaceIdentity || workspacePath}::${provider}`;
    activeSkillProjectionKey = projectionKey;
    const hasCachedSkills =
      currentState.skills.length > 0 &&
      loadedSkillServiceAuthorityId === serviceAuthorityId &&
      currentState.loadedWorkspacePath === workspacePath &&
      currentState.loadedWorkspaceIdentity === normalizedWorkspaceIdentity &&
      currentState.loadedProvider === provider;
    // Switching the agent filter triggers initialize.
    // It used to always set loading=true, first clearing to "Loading" and then rendering the result, causing the list to flicker.
    // This is changed to "only a cache of the same workspace+provider may be reused", to avoid the previous set of skills being wrongly shown in the current session.
    set({
      workspacePath,
      workspaceIdentity: normalizedWorkspaceIdentity,
      provider,
      skills: hasCachedSkills ? currentState.skills : [],
      capability: hasCachedSkills ? currentState.capability : null,
      loading: !hasCachedSkills,
      error: null,
    });
    try {
      // The chat input area mounts multiple skill consumers at once (such as the $ mention and the / panel).
      // Before, on first paint they would concurrently trigger the same list request, which amplified the service layer mirror sync race into a user-visible error.
      // Here dedup is first done by workspace+provider, and only one request result is reused in the same round.
      const result = await loadSkillsOnce(
        workspacePath,
        provider,
        skillsService,
        normalizedWorkspaceIdentity ?? undefined,
      );
      if (activeSkillProjectionKey !== projectionKey) return;
      loadedSkillServiceAuthorityId = serviceAuthorityId;
      set({
        skills: result.skills,
        capability: result.capability,
        loading: false,
        loadedWorkspacePath: workspacePath,
        loadedWorkspaceIdentity: normalizedWorkspaceIdentity,
        loadedProvider: provider,
      });
    } catch (error) {
      if (activeSkillProjectionKey !== projectionKey) return;
      logger.error("[skills] initialize failed", {
        workspacePath,
        provider,
        error: error instanceof Error ? error.message : String(error),
      });
      set({
        loading: false,
        error: error instanceof Error ? error.message : String(error),
        loadedWorkspacePath: workspacePath,
        loadedWorkspaceIdentity: normalizedWorkspaceIdentity,
        loadedProvider: provider,
      });
    }
  },
  async refresh(skillsService: ISkillsService, workspaceIdentity?: string) {
    const workspacePath = get().workspacePath;
    if (!workspacePath) {
      return;
    }
    const workspaceIdentityFromState =
      workspaceIdentity?.trim() || get().workspaceIdentity || undefined;
    const provider = normalizeAgentProviderToSparkAgent(get().provider);
    const serviceAuthorityId = getServiceAuthorityId(skillsService);
    const projectionKey = `${serviceAuthorityId}::${workspaceIdentityFromState || workspacePath}::${provider}`;
    activeSkillProjectionKey = projectionKey;
    const hasCachedSkills =
      get().skills.length > 0 && loadedSkillServiceAuthorityId === serviceAuthorityId;
    // Bugfix: toggling a skill triggers a refresh, and before it set loading to true every time,
    // the Settings list would first switch to "Loading" and then back to data, and the user saw the whole list flash.
    // This is changed to "show blocking loading only the first time when there is no cache"; when there is a cache, refresh in the background and keep the current list.
    set({
      skills: hasCachedSkills ? get().skills : [],
      capability: hasCachedSkills ? get().capability : null,
      loading: !hasCachedSkills,
      error: null,
    });
    // Bugfix: refresh must guarantee getting the "latest" server-side result.
    // Previously calling loadSkillsOnce directly reused an in-flight old request,
    // so after copying a skill to the common directory the chat mention still saw the old list.
    // Here refresh explicitly skips the in-flight cache and forces a new request.
    inFlightSkillLoads.delete(
      getSkillLoadKey(workspacePath, provider, skillsService, workspaceIdentityFromState),
    );
    try {
      const result = await loadSkillsOnce(
        workspacePath,
        provider,
        skillsService,
        workspaceIdentityFromState,
      );
      if (activeSkillProjectionKey !== projectionKey) return;
      loadedSkillServiceAuthorityId = serviceAuthorityId;
      set({
        skills: result.skills,
        capability: result.capability,
        loading: false,
        loadedWorkspacePath: workspacePath,
        loadedWorkspaceIdentity: workspaceIdentityFromState ?? null,
        loadedProvider: provider,
      });
    } catch (error) {
      if (activeSkillProjectionKey !== projectionKey) return;
      logger.error("[skills] refresh failed", {
        workspacePath,
        provider,
        error: error instanceof Error ? error.message : String(error),
      });
      set({
        loading: false,
        error: error instanceof Error ? error.message : String(error),
        loadedWorkspacePath: workspacePath,
        loadedWorkspaceIdentity: workspaceIdentityFromState ?? null,
        loadedProvider: provider,
      });
    }
  },
  async setEnabled(
    skillId: string,
    providerOrEnabled: SparkProvider | boolean,
    scopeOrSkillsService: SkillSummary["scope"] | ISkillsService,
    enabledOrSkillsService?: boolean | ISkillsService,
    maybeSkillsService?: ISkillsService,
    workspaceIdentity?: string,
  ) {
    const workspacePath = get().workspacePath;
    if (!workspacePath) {
      return;
    }
    const workspaceIdentityFromState =
      workspaceIdentity?.trim() || get().workspaceIdentity || undefined;
    const legacyCall = typeof providerOrEnabled === "boolean";
    const provider = normalizeAgentProviderToSparkAgent(
      legacyCall ? get().provider : providerOrEnabled,
    );
    const scope = legacyCall ? undefined : (scopeOrSkillsService as SkillSummary["scope"]);
    const enabled = legacyCall ? providerOrEnabled : (enabledOrSkillsService as boolean);
    const skillsService = legacyCall
      ? (scopeOrSkillsService as ISkillsService)
      : maybeSkillsService;
    if (!skillsService) {
      set({ error: "skillsService is required" });
      return;
    }
    try {
      await skillsService.setEnabled({
        workspacePath,
        workspaceIdentity: workspaceIdentityFromState,
        provider,
        ...(scope ? { scope } : {}),
        skillId,
        enabled,
      });
      await get().refresh(skillsService, workspaceIdentityFromState);
    } catch (error) {
      set({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },
}));

type SkillStoreE2EBridge = typeof useSkillStore;

declare global {
  interface Window {
    __skillStoreE2E?: SkillStoreE2EBridge;
  }
}

if (shouldExposeE2EStoreBridge()) {
  // The E2E diagnostic entry must be explicitly turned on by WDIO, and must not reuse SPARK_ENV=test, to avoid the product test environment exposing a mutable global store.
  window.__skillStoreE2E = useSkillStore;
}

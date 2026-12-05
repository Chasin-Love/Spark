import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useSparkAgentService } from "@/hooks/useSparkAgentService.js";
import { toast } from "@/components/ui/toast.js";
/* eslint-disable max-lines -- The Composer draft owner closes selection, body and submit lifecycle together, keeping a single state boundary. */
// The current edit is held by the Composer; entering an existing Session restores permission/Plan from the current snapshot, and online only responds to new changes.
// A menu click saves the Renderer intent immediately, and Prewarm and Submission only consume it, never overwrite it in reverse.
//
// Workspace presentation hydration provides only mode and slash commands; model candidates, capabilities and the preferred value
// all come uniformly from the target Host ModelSelectionView.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SPARK_AGENT_PROVIDER, resolveExecutionState } from "@spark/shared";
import type {
  DraftModelMigrationNotice,
  DraftModelMigrationRule,
  SparkConfigOption,
  ModelSelection,
  SparkProvider,
  SparkSlashCommand,
} from "@spark/shared";
import type { SessionConfigState } from "@spark/shared/zcode-protocol-v4";
import type { IModelSelectionService } from "@spark/services";
import { completeNewModelSelection } from "@spark/provider";
import {
  useModelSelectionServiceView,
  type ModelSelectionRead,
} from "@/hooks/useModelSelectionView.js";
import { submissionModeSchema } from "@spark/shared/zcode-protocol-v4";
import { prepareWorkspaceWithSparkSessionService } from "@/hooks/useWorkspacePrepare.js";
import { useSparkSessionService } from "@/hooks/useSparkSessionService.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { parseModelPickerValue } from "@/lib/sparkSessionProjection.js";
import {
  isSameModelSelection,
  replaceComposerRecentModelSelection,
  resolveDraftInitialModelSelection,
} from "@/lib/composerRecent.js";
import { initializeNewTaskDraft } from "@/v4/composer/newTaskDraft.js";
import { useComposerClientNamespace, useOptionalServices } from "@/hooks/useServices.js";
import { resolveComposerScope, composerScopeKey } from "@/v4/composer/composerDraftStore.js";
import {
  decideDraftModelMigration,
  markDraftModelMigrationNoticeShown,
  readDraftModelMigrationMarker,
  shouldShowDraftModelMigrationNotice,
  writeDraftModelMigrationMarker,
  type DraftModelMigrationSource,
} from "@/v4/composer/draftModelMigration.js";
import {
  clearV4ComposerDraft,
  persistV4ComposerDraft,
  readV4ComposerDraft,
  V4_DRAFT_SCOPE_ROOT,
  type V4ComposerDraft,
} from "@/v4/composer/composerDraftStore.js";
import { resolveAppFollowupMode } from "@/v4/composer/followupModeSettings.js";
import { isComposerEditScopeId } from "@/composer-edit-mode/contract.js";
import { logger } from "@/logger.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";

/** Catalog hydration single-flight (per workspaceKey): the draft, an existing session and a strict-mode double mount share one RPC. */
const workspaceCatalogHydrationFlights = new Map<string, Promise<void>>();

export function applyDraftModelSelection(
  current: Partial<SessionConfigState>,
  model: ModelSelection,
): Partial<SessionConfigState> {
  const next = {
    ...current,
    modelSelection: {
      providerId: model.providerId,
      modelId: model.modelId,
      ...(model.options ? { options: { ...model.options } } : {}),
    },
    provider: model.providerId,
    model: model.modelId,
  };
  // thought is a companion config of the model. Keeping the source thought after a model switch would make the pre-first-send config barrier
  // treat it as a "same-model explicit thought switch" and write it again after the target model has switched successfully, so it must be cleared first.
  delete next.thought;
  return next;
}

export function shouldHydrateWorkspaceCatalog(params: {
  configOptions: readonly SparkConfigOption[];
  sessionId: string | null;
  slashCommands: readonly SparkSlashCommand[];
}): boolean {
  const hasModePresentation = params.configOptions.some(
    (option) => option.category === "mode" && option.type === "select",
  );
  // slashCommands belong to the workspace identity and are not restored with an existing session projection.
  // So an existing session must also hydrate independently whenever the catalog is empty; the mode catalog is no longer provided indirectly through the model catalog either.
  return params.slashCommands.length === 0 || !hasModePresentation;
}

export type ComposerDraftContent = Pick<V4ComposerDraft, "text" | "editorStateJson" | "mention">;

export interface ComposerSubmissionDraftTransactionResult {
  current: boolean;
  applied: boolean;
}

export interface ComposerSubmissionDraftTransaction {
  claim: () => boolean;
  restore: () => ComposerSubmissionDraftTransactionResult;
  finalize: () => ComposerSubmissionDraftTransactionResult | null;
  release: () => void;
  matchesTarget: (scopeToken: symbol) => boolean;
}

export interface DraftConfigControl {
  modelSelectionRead: ModelSelectionRead;
  /** The config of the Renderer's next submission; restore adopts the current permission, and online authorization syncs only the corresponding field. */
  draftConfig: Partial<SessionConfigState>;
  /** The config (partial) selected by the draft; carried via buildDraftCreateConfigPayload at createSession. */
  draftConfigRef: React.RefObject<Partial<SessionConfigState>>;
  /** The initialization config frozen for the current draft lifecycle; used only when establishing prewarm/createSession. */
  resolveInitialDraftConfig: () => Partial<SessionConfigState> | undefined;
  composerDraft: V4ComposerDraft;
  /** The current scope incarnation; Root promotion keeps the same token, and leaving and returning generates a new token. */
  composerDraftScopeToken: symbol;
  /** The input hot path only buffers the body, and triggers neither a parent render nor localStorage. */
  stageComposerContent: (content: ComposerDraftContent) => void;
  /** Capture a one-shot lifecycle closer for effect setup; after a switch it still writes back only to that scope incarnation. */
  captureComposerContentLifecycleCommit: () => (content: ComposerDraftContent) => void;
  /** The send transaction is bound to the scope at submit time; neither failure recovery nor success settlement may write into a scope switched to later. */
  captureComposerSubmissionDraftTransaction: (
    content: ComposerDraftContent,
  ) => ComposerSubmissionDraftTransaction;
  /** An ordinary save only persists the existing body buffer, and does not publish a whole-page config update. */
  persistComposerContent: (content: ComposerDraftContent) => void;
  updateComposerContent: (content: ComposerDraftContent) => void;
  replaceComposerDraft: (draft: Omit<V4ComposerDraft, "updatedAt">) => void;
  /** After a new task is admitted, atomically transfer the current full Root Draft to the real Session scope. */
  promoteComposerDraft: (createdSessionId: string) => boolean;
  /** Capture the original intent before submit; call the returned function only after authoritative accepted. */
  captureAcceptedModelSelection: (
    selection: ModelSelection,
    expectedSelection?: ModelSelection,
  ) => () => void;
  handleDraftSelectModel: (modelProvider: string, model: string, reasoningLevel?: string) => void;
  handleDraftSelectThought: (thought: string) => void;
  handleDraftSwitchMode: (mode: string) => void;
  /** A composer edit submission has settled: when exiting the edit state back to the original draft, keep the edit state's model and mode (Plan is not kept). */
  keepEditConfigOnExit: (editScopeId: string) => void;
  /** After the prewarm identity is ready, observe new authorizations of the owning draft, without changing the Composer's root scope. */
  observeDraftPermissionGrant: (
    sourceSessionId: string,
    config: Partial<SessionConfigState>,
  ) => void;
  /** The bubble copy table for when a server rule migrated the draft model opened this time and this device has not been prompted for that rule version. */
  modelMigrationNotice: DraftModelMigrationNotice | null;
  /** Called when the bubble is really shown; afterwards the same rule version is not prompted again. */
  markModelMigrationNoticeShown: () => void;
  dismissModelMigrationNotice: () => void;
}

interface ComposerDraftPersistenceTarget {
  scopeKey: string;
  incarnation: symbol;
  contentRevision: { current: number };
  baseDraft: V4ComposerDraft;
  persist: (draft: V4ComposerDraft) => boolean;
}

interface ComposerState {
  scopeKey: string;
  incarnation: symbol;
  workspaceKey: string;
  draft: V4ComposerDraft;
  /** edit = the edit scope of the composer edit state: content and config are prefilled on entering the edit state and do not follow the Session snapshot. */
  initialization: "new-task" | "session" | "promotion" | "edit";
  observedConfig?: {
    sourceSessionId?: string;
    permissionGrantId?: string;
    planTransitionId?: string;
  };
  promotedSessionId?: string;
  /** The source of the model and the original selection when this Root draft was opened; only they take part in server draft model migration. */
  migration?: { source: DraftModelMigrationSource; base: ModelSelection };
}

function hasSameComposerDraftContent(left: V4ComposerDraft, right: V4ComposerDraft): boolean {
  return (
    left.text === right.text &&
    left.editorStateJson === right.editorStateJson &&
    left.mention === right.mention
  );
}

export function useDraftConfigControl(params: {
  workspacePath: string;
  workspaceIdentity?: string;
  provider?: SparkProvider;
  /** A session switch restores text/model, while permission and Plan use the current snapshot. */
  sessionId: string | null;
  /** Only the first projection matching the current Session can be used for initialization; null means restore has not finished yet. */
  sessionConfig?: Partial<SessionConfigState> | null;
  /** The Agent may be started only after the provider registry has passed the renderer readiness gate. */
  agentStartupAllowed?: boolean;
  modelSelectionService: IModelSelectionService | null;
  /** Composer edit state: the draft switches to that Session's edit scope, and the original draft stays untouched in its original scope. */
  editScopeId?: string | null;
}): DraftConfigControl {
  const { intl } = useSparkIntl();
  const {
    workspacePath,
    workspaceIdentity,
    provider,
    sessionId,
    sessionConfig,
    agentStartupAllowed = true,
    modelSelectionService,
    editScopeId = null,
  } = params;
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const displayProvider = provider ?? SPARK_AGENT_PROVIDER;
  const agentService = useSparkAgentService(workspacePath, null, workspaceIdentity);
  useEffect(() => {
    const subscription = agentService.onDynamicPluginStartupDegraded({
      workspacePath,
      workspaceIdentity,
    })(() => {
      toast(intl.formatMessage({ id: "plugins.startupTimeout" }), {
        variant: "warning",
        durationMs: 10_000,
        dedupeKey: `plugins-startup:${workspaceKey}`,
      });
    });
    return () => subscription.dispose();
  }, [agentService, intl, workspacePath, workspaceIdentity, workspaceKey]);
  const sparkSessionService = useSparkSessionService(workspacePath, null, workspaceIdentity);
  const { settings: sharedSettings } = useSettings();
  const appFollowupMode = resolveAppFollowupMode(sharedSettings);
  const scopeId = sessionId === null ? V4_DRAFT_SCOPE_ROOT : (editScopeId ?? sessionId);
  const clientNamespace = useComposerClientNamespace();
  const draftProjectId = useSparkSessionStore(
    (state) => state.workspaces[workspaceKey]?.draftProjectId,
  );
  const rootScope = useMemo(
    () => resolveComposerScope(draftProjectId, workspaceIdentity, clientNamespace),
    [draftProjectId, workspaceIdentity, clientNamespace],
  );
  const draftFocusVersion = useSparkSessionStore((state) =>
    sessionId === null ? (state.workspaces[workspaceKey]?.draftFocusVersion ?? 0) : 0,
  );
  // New Task can reuse the same pane; with no text, Recent must be fetched again, and one cannot clear only the disk while leaving stale memory.
  const scopeKey = JSON.stringify([
    workspaceKey,
    scopeId,
    draftFocusVersion,
    sessionId === null ? composerScopeKey(rootScope) : null,
  ]);
  const navigationInitialization = useSparkSessionStore((state) => {
    const workspace = state.workspaces[workspaceKey];
    return workspace?.activeTaskId === sessionId &&
      workspace?.composerInitialization?.taskId === sessionId
      ? workspace.composerInitialization
      : undefined;
  });
  const loadedScope = useMemo<ComposerState>(() => {
    const saved = readV4ComposerDraft(workspacePath, workspaceIdentity, scopeId, rootScope);
    return {
      scopeKey,
      incarnation: Symbol(scopeKey),
      workspaceKey,
      draft: saved ?? { text: "", updatedAt: 0, ...navigationInitialization?.config },
      initialization: isComposerEditScopeId(scopeId)
        ? "edit"
        : sessionId === null || (!saved && navigationInitialization)
          ? "new-task"
          : "session",
      // An already-initialized text draft is the migration source of this open; an old draft missing mode is later initialized from Recent instead.
      ...(sessionId === null && saved?.mode && saved.modelSelection
        ? { migration: { source: "rootDraft" as const, base: saved.modelSelection } }
        : {}),
    };
  }, [scopeKey]);
  const [storedState, setStoredState] = useState(loadedScope);
  const stagedContentRef = useRef<
    | (ComposerDraftPersistenceTarget & {
        content: Pick<V4ComposerDraft, "text" | "editorStateJson" | "mention">;
      })
    | null
  >(null);
  // The original scope state before entering the composer edit state.
  // Root cause of the bug: on exiting the edit state back to the original scope it was reloaded as "session", observedConfig was empty, and the first-frame snapshot
  // overwrote the draft's mode/Plan with the Session's current config (after canceling an edit in PA158-05 Plan went from true to false).
  // The edit state only borrows the composer temporarily and the original scope's observation progress was not interrupted, so on exit the state from before entering is reused;
  // the draft prefers storage (the latest body was already persisted when leaving the scope), and when nothing was persisted uses the in-memory draft from before entering.
  // Override only when entering the edit state, and do not clear during render: one switch may render several times, and clearing would make later renders
  // fall back to re-initialization.
  const suspendedStateRef = useRef<ComposerState | null>(null);
  const suspended = suspendedStateRef.current;
  // The edit scope key whose submission has settled (docs/ui/composer-edit-mode.md "Toolbar config on leaving the edit state").
  // Root cause of the bug: exiting the edit state restored only the draft from before entering, and the model changed in the edit state was swapped back to the old model after submit, so the next message
  // quietly used the old model again. On a successful submit the model and mode are swapped in during the same render as the exit, not changed after exiting, to avoid flashing back for one frame;
  // a cancel does not mark, and everything is restored. The scope of each edit carries a fresh nonce, so an old marker does not hit the next edit.
  const keptEditScopeKeyRef = useRef<string | null>(null);
  // The first send is an address migration of the same pane, keeping the new edit in between; switching pages or unmounting does not keep a second copy of the config.
  let currentState: ComposerState =
    storedState.scopeKey === scopeKey
      ? storedState
      : storedState.initialization === "edit" && suspended?.scopeKey === scopeKey
        ? {
            ...suspended,
            draft: withKeptEditConfig(
              loadedScope.draft.updatedAt > 0 ? loadedScope.draft : suspended.draft,
              keptEditScopeKeyRef.current === storedState.scopeKey ? storedState.draft : null,
            ),
          }
        : storedState.workspaceKey === workspaceKey && storedState.promotedSessionId === sessionId
          ? {
              ...storedState,
              scopeKey,
              // Root -> session promotion is an address migration of the same pane; the send transaction must reuse the same incarnation.
              incarnation: storedState.incarnation,
              initialization: "promotion",
              observedConfig: undefined,
              promotedSessionId: undefined,
            }
          : loadedScope;
  if (
    storedState.scopeKey !== scopeKey &&
    currentState.initialization === "edit" &&
    storedState.initialization !== "edit"
  ) {
    suspendedStateRef.current = storedState;
  }
  let draft = currentState.draft;
  // The View resolves only the selection at the start of this render; the migration judgment must confirm the View's input is the original selection.
  const modelSelectionInput = draft.modelSelection;
  const modelSelectionRead = useModelSelectionServiceView(
    modelSelectionService,
    true,
    "remote-waiting",
    {
      selection: modelSelectionInput ?? null,
    },
  );
  const modelSelectionView =
    modelSelectionRead.state.status === "ready" ? modelSelectionRead.state.view : null;
  if (currentState.initialization === "new-task" && !draft.mode && modelSelectionView) {
    const initialized = initializeNewTaskDraft(
      draft,
      workspacePath,
      workspaceIdentity,
      modelSelectionView,
      rootScope,
    );
    draft = initialized.draft;
    if (sessionId === null && initialized.recentModelSelection)
      currentState = {
        ...currentState,
        migration: { source: "recent", base: initialized.recentModelSelection },
      };
  }
  // An empty config initialized permissions first, and the old logic then permanently skipped model initialization because a mode already existed.
  // Only fill in the first usable selection for a Root draft with no model original intent; the body, permissions and Plan are not reset,
  // and neither an invalid old selection, an existing Session, nor a share-imported config is replaced.
  if (sessionId === null && !draft.modelSelection && modelSelectionView) {
    const selection = resolveDraftInitialModelSelection(modelSelectionView, null).selection;
    if (selection) draft = { ...draft, modelSelection: selection };
  }
  // The mode/Plan of the edit scope is the submit config of this edit, and must not be overwritten by the first-frame initialization of the Session snapshot.
  if (sessionId && sessionConfig && currentState.initialization !== "edit") {
    const previous = currentState.observedConfig;
    const observedConfig = {
      permissionGrantId: sessionConfig.permissionGrant?.interactionId,
      planTransitionId: sessionConfig.planTransition?.toolCallId,
    };
    const firstSnapshot = !previous;
    const mode = submissionModeSchema.safeParse(sessionConfig.mode);
    const currentMode = mode.success && mode.data !== "plan" ? mode.data : "build";
    const currentPlan = resolveExecutionState(sessionConfig).planEnabled;
    if (firstSnapshot && currentState.initialization === "session") {
      // When a draft body existed the old model used to be kept, so a tier change confirmed while away was undone on return when sending.
      // An ordinary session config follows the Session, keeping the body; new tasks and the message-edit scope do not take this restore branch.
      draft = {
        ...draft,
        mode: currentMode,
        planEnabled: currentPlan,
        modelSelection: sessionConfig.modelSelection,
      };
    } else if (previous) {
      // Only handle new associations that appeared after this open; use the latest snapshot values, and a fixed yolo/Plan must not be derived from historical events.
      const permissionChanged =
        observedConfig.permissionGrantId &&
        observedConfig.permissionGrantId !== previous.permissionGrantId;
      const planChanged =
        observedConfig.planTransitionId &&
        observedConfig.planTransitionId !== previous.planTransitionId;
      if (permissionChanged || planChanged)
        draft = {
          ...draft,
          ...(permissionChanged ? { mode: currentMode } : {}),
          ...(planChanged ? { planEnabled: currentPlan } : {}),
        };
    }
    if (
      firstSnapshot ||
      observedConfig.permissionGrantId !== previous.permissionGrantId ||
      observedConfig.planTransitionId !== previous.planTransitionId
    ) {
      currentState = { ...currentState, observedConfig };
    }
  }
  if (draft !== currentState.draft) currentState = { ...currentState, draft };
  if (currentState !== storedState) setStoredState(currentState);
  const stateRef = useRef(currentState);
  stateRef.current = currentState;
  // Reason: clearing the draft by revision would permanently write a brief unavailability as an empty selection. Here only the current result is derived,
  // and the body/mode autosave keeps saving the original intent in draft; when the read is not ready the display is kept, and submission is blocked by the View gate.
  // When an existing session's first config has not been restored, the View with a null selection is only the new-task default, and must not be shown for this session.
  // The edit scope's config is explicitly preset on entering the edit state, and does not wait for the Session snapshot (docs/ui/composer-edit-mode.md).
  const sessionConfigPending =
    sessionId !== null && currentState.initialization !== "edit" && !currentState.observedConfig;
  const effectiveSelection =
    modelSelectionView && !sessionConfigPending
      ? (modelSelectionView.effectiveSelection ?? undefined)
      : draft.modelSelection;
  const draftConfig = useMemo<Partial<SessionConfigState>>(
    () => ({
      mode:
        currentState.initialization === "session" && !currentState.observedConfig
          ? undefined
          : draft.mode,
      planEnabled: draft.planEnabled ?? false,
      modelSelection: effectiveSelection,
      provider: effectiveSelection?.providerId ?? "",
      model: effectiveSelection?.modelId ?? "",
      thought: effectiveSelection?.options?.reasoningLevel ?? "",
    }),
    [
      draft.mode,
      draft.planEnabled,
      effectiveSelection,
      currentState.initialization,
      currentState.observedConfig,
    ],
  );
  const draftConfigRef = useRef(draftConfig);
  draftConfigRef.current = draftConfig;
  const createDraftPersistence = useCallback(
    (targetScopeId = stateRef.current.promotedSessionId ?? scopeId) => {
      const workspace = useSparkSessionStore
        .getState()
        .getWorkspaceState(workspacePath, workspaceIdentity);
      return (value: V4ComposerDraft) => {
        const current = useSparkSessionStore
          .getState()
          .getWorkspaceState(workspacePath, workspaceIdentity);
        // Root cause of the bug: after autosave no longer triggers a parent render, an old closure could write back the ownership of an already-closed group.
        // The same draft reads the latest intent from the single owner; when a new draft/project has taken over, the original scope's ownership is still frozen.
        const placement =
          current.draftFocusVersion === workspace.draftFocusVersion &&
          current.draftProjectId === workspace.draftProjectId
            ? current
            : workspace;
        return persistV4ComposerDraft(
          workspacePath,
          workspaceIdentity,
          targetScopeId,
          scopeId === V4_DRAFT_SCOPE_ROOT
            ? {
                ...value,
                projectId:
                  placement.draftProjectId !== undefined
                    ? placement.draftProjectId
                    : value.projectId,
                // undefined is an explicit group revocation, and must not fall back to the taskGroupId in the old body snapshot.
                taskGroupId: placement.draftTaskGroupId,
              }
            : value,
          rootScope,
        );
      };
    },
    [workspacePath, workspaceIdentity, scopeId, rootScope],
  );
  const draftPersistence = createDraftPersistence();
  const draftPersistenceRef = useRef(draftPersistence);
  draftPersistenceRef.current = draftPersistence;
  const incarnation = currentState.incarnation;
  const scopeContentRevisionRef = useRef(new Map<string, { current: number }>());
  const promotedRevisionSourceKey =
    currentState.initialization === "promotion" && storedState.scopeKey !== scopeKey
      ? storedState.scopeKey
      : scopeKey;
  const scopePersistenceTarget = useMemo<ComposerDraftPersistenceTarget>(() => {
    const contentRevision = scopeContentRevisionRef.current.get(promotedRevisionSourceKey) ?? {
      current: 0,
    };
    scopeContentRevisionRef.current.set(scopeKey, contentRevision);
    return {
      scopeKey,
      incarnation,
      contentRevision,
      baseDraft: stateRef.current.draft,
      persist: createDraftPersistence(),
    };
  }, [createDraftPersistence, incarnation, promotedRevisionSourceKey, scopeKey]);
  const bumpScopeContentRevision = useCallback((target: ComposerDraftPersistenceTarget) => {
    target.contentRevision.current += 1;
  }, []);
  const persistDraft = useCallback(
    (value: V4ComposerDraft) => draftPersistenceRef.current(value),
    [],
  );
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (navigationInitialization)
      useSparkSessionStore
        .getState()
        .consumeComposerInitialization(workspacePath, navigationInitialization, workspaceIdentity);
  }, [scopeKey, navigationInitialization, workspacePath, workspaceIdentity]);
  const isCurrentScope = useCallback(
    () =>
      mountedRef.current &&
      stateRef.current.scopeKey === scopeKey &&
      stateRef.current.incarnation === incarnation &&
      (sessionId !== null ||
        (useSparkSessionStore.getState().getWorkspaceState(workspacePath, workspaceIdentity)
          .draftFocusVersion ?? 0) === draftFocusVersion),
    [scopeKey, incarnation, sessionId, workspacePath, workspaceIdentity, draftFocusVersion],
  );
  const mergeStagedContent = useCallback(
    (current: V4ComposerDraft): V4ComposerDraft => {
      const staged = stagedContentRef.current;
      if (!staged || staged.scopeKey !== scopeKey) return current;
      return {
        ...current,
        editorStateJson: undefined,
        mention: undefined,
        ...staged.content,
      };
    },
    [scopeKey],
  );
  useEffect(() => {
    if (!hasSameComposerDraftContent(scopePersistenceTarget.baseDraft, currentState.draft)) {
      bumpScopeContentRevision(scopePersistenceTarget);
    }
    scopePersistenceTarget.baseDraft = currentState.draft;
    scopePersistenceTarget.persist = draftPersistenceRef.current;
    const pending = stagedContentRef.current;
    if (pending?.scopeKey === scopeKey) {
      pending.baseDraft = currentState.draft;
      pending.persist = draftPersistenceRef.current;
    }
  }, [currentState.draft, scopeKey, scopePersistenceTarget]);
  useEffect(
    () => () => {
      const pending = stagedContentRef.current;
      if (!pending || pending.scopeKey !== scopeKey) return;
      pending.persist({
        ...pending.baseDraft,
        editorStateJson: undefined,
        mention: undefined,
        ...pending.content,
      });
      stagedContentRef.current = null;
    },
    [scopeKey],
  );
  const lastPersistedDraftRef = useRef<V4ComposerDraft | null>(null);
  useEffect(() => {
    if (
      draft.mode &&
      draft !== lastPersistedDraftRef.current &&
      stateRef.current.draft === draft &&
      stateRef.current.scopeKey === scopeKey
    ) {
      persistDraft(mergeStagedContent(draft));
      lastPersistedDraftRef.current = draft;
    }
  }, [draft, scopeKey, persistDraft, mergeStagedContent]);
  const updateComposerDraft = useCallback(
    (update: (current: V4ComposerDraft) => V4ComposerDraft) => {
      // A delayed editor callback from an old scope must not write into the session just switched to.
      if (!isCurrentScope()) return;
      const previous = mergeStagedContent(stateRef.current.draft);
      const next = update(previous);
      if (!hasSameComposerDraftContent(previous, next)) {
        bumpScopeContentRevision(scopePersistenceTarget);
      }
      const staged = stagedContentRef.current;
      if (staged?.scopeKey === scopeKey) stagedContentRef.current = null;
      const nextState = { ...stateRef.current, draft: next };
      stateRef.current = nextState;
      scopePersistenceTarget.baseDraft = next;
      scopePersistenceTarget.persist = draftPersistenceRef.current;
      const selection =
        next.modelSelection === previous.modelSelection
          ? draftConfigRef.current.modelSelection
          : next.modelSelection;
      draftConfigRef.current = {
        mode: next.mode,
        planEnabled: next.planEnabled ?? false,
        modelSelection: selection,
        provider: selection?.providerId ?? "",
        model: selection?.modelId ?? "",
        thought: selection?.options?.reasoningLevel ?? "",
      };
      setStoredState(nextState);
      persistDraft(next);
      lastPersistedDraftRef.current = next;
    },
    [isCurrentScope, mergeStagedContent, persistDraft, scopePersistenceTarget],
  );
  const updateDraftConfig = useCallback(
    (update: (current: Partial<SessionConfigState>) => Partial<SessionConfigState>) => {
      const next = update(draftConfigRef.current);
      const mode = submissionModeSchema.safeParse(next.mode);
      updateComposerDraft((current) => ({
        ...current,
        mode: mode.success ? mode.data : current.mode,
        modelSelection: next.modelSelection,
        // An explicit selection made while an import waits for the catalog is also a valid selection, and must not be overwritten by default initialization again.
        ...(current.mode ? {} : { mode: mode.success ? mode.data : "build" }),
      }));
    },
    [updateComposerDraft],
  );

  // ── Server draft model migration (docs/chat/draft-model-migration.md) ──
  // Read the rule once each time a Root draft is opened; the Host caches by the server interval, and a read also triggers a refresh of an expired snapshot.
  const clientConfigService = useOptionalServices()?.clientConfigService ?? null;
  const [migrationRule, setMigrationRule] = useState<{
    incarnation: symbol;
    rule: DraftModelMigrationRule | null | "unknown";
  } | null>(null);
  useEffect(() => {
    if (sessionId !== null || !clientConfigService) return;
    let active = true;
    void Promise.resolve()
      .then(() => clientConfigService.getSnapshot())
      .then(
        (snapshot) => {
          if (active) setMigrationRule({ incarnation, rule: snapshot.draftModelMigration ?? null });
        },
        (error: unknown) => {
          if (!active) return;
          logger.debug("[draft-model-migration] Failed to read the rules, not migrating on this open", { error });
          setMigrationRule({ incarnation, rule: "unknown" });
        },
      );
    return () => {
      active = false;
    };
  }, [clientConfigService, incarnation, sessionId]);
  // Root cause of the bug: the bubble used to be bound to the incarnation of this open. After the first-screen migration on restart, the user immediately clicking "New" would make
  // draftFocusVersion rebuild the scope, the bubble was discarded before being shown, and the migration marker was already written, so it was never prompted again.
  // The bubble writes "prompted" only when shown, so the pending-display state is kept by draft scope, and keeps showing when the same scope is reopened.
  // Root cause of the bug: the state was kept forever after display, so when the user did not dismiss the bubble and sent by keyboard, then came back to create a new one in the same project, the old bubble popped up again.
  // A bubble that has been shown ends after leaving that draft (first send into a session, switching to another scope); reopening the same scope does not count as leaving.
  const migrationScopeKey = composerScopeKey(rootScope);
  const [migrationNotice, setMigrationNotice] = useState<{
    scopeKey: string;
    revision: number;
    /** Fixed with the rule at migration time; the copy is picked by this device's language at display time. */
    notice: DraftModelMigrationNotice;
    shown?: boolean;
  } | null>(null);
  const migrationDecidedRef = useRef<symbol | null>(null);
  const migration = currentState.migration;
  useEffect(() => {
    if (sessionId !== null || !migration || migrationDecidedRef.current === incarnation) return;
    // After this render the draft may already have been handed to the first send (claim clears the source synchronously), so the latest state prevails.
    if (stateRef.current.migration !== migration) return;
    // The user changed the model first: this open no longer migrates, to avoid the rule overriding an explicit selection when it is later changed back to the original model.
    if (!isSameModelSelection(draft.modelSelection, migration.base)) {
      migrationDecidedRef.current = incarnation;
      logger.debug("[draft-model-migration] The user picked another model, skipping", { source: migration.source });
      return;
    }
    if (
      !modelSelectionView ||
      !isSameModelSelection(modelSelectionInput, migration.base) ||
      migrationRule?.incarnation !== incarnation
    )
      return;
    migrationDecidedRef.current = incarnation;
    const { rule } = migrationRule;
    // When the rule is unknown or not delivered, no marker is written, and it is judged again on the next open.
    if (rule === "unknown" || rule === null) return;
    const decision = decideDraftModelMigration({
      rule,
      marker: readDraftModelMigrationMarker(rootScope, migration.source),
      base: migration.base,
      view: modelSelectionView,
    });
    if (decision.kind !== "migrate") {
      if (decision.kind === "settle")
        writeDraftModelMigrationMarker(rootScope, migration.source, rule.revision);
      logger.debug("[draft-model-migration] Decision finished", {
        kind: decision.kind,
        reason: decision.reason,
        source: migration.source,
        revision: rule.revision,
      });
      return;
    }
    if (!isCurrentScope()) return;
    // The same path as selecting a model in the menu: the draft and prewarm only consume the Renderer intent, and the model is submitted atomically with the first send.
    updateDraftConfig((current) => applyDraftModelSelection(current, decision.selection));
    if (migration.source === "recent")
      replaceComposerRecentModelSelection(rootScope, migration.base, decision.selection);
    writeDraftModelMigrationMarker(rootScope, migration.source, rule.revision);
    // At most once per scope per rule version; production builds also need it to investigate user feedback, so it goes to the lifecycle log.
    logger.lifecycle.info("[draft-model-migration] The draft model was migrated by the server rules", {
      source: migration.source,
      revision: rule.revision,
      providerId: decision.selection.providerId,
      fromModelId: decision.from.modelId,
      toModelId: decision.selection.modelId,
    });
    // The client has no default copy: when the rule carries no copy it only migrates and does not suspend a bubble.
    if (rule.notice && shouldShowDraftModelMigrationNotice(rule.revision))
      setMigrationNotice({
        scopeKey: migrationScopeKey,
        revision: rule.revision,
        notice: rule.notice,
      });
  }, [
    draft.modelSelection,
    incarnation,
    isCurrentScope,
    migration,
    migrationRule,
    migrationScopeKey,
    modelSelectionInput,
    modelSelectionView,
    rootScope,
    sessionId,
    updateDraftConfig,
  ]);
  // After the first send the pane migrates to the formal session and the draft bubble ends with it; it is also not shown when switching to another scope.
  const visibleMigrationNotice =
    sessionId === null && migrationNotice?.scopeKey === migrationScopeKey ? migrationNotice : null;
  const migrationNoticeLeft = migrationNotice?.shown === true && visibleMigrationNotice === null;
  useEffect(() => {
    if (migrationNoticeLeft) setMigrationNotice(null);
  }, [migrationNoticeLeft]);
  const markModelMigrationNoticeShown = useCallback(() => {
    if (!migrationNotice || migrationNotice.shown) return;
    markDraftModelMigrationNoticeShown(migrationNotice.revision);
    setMigrationNotice((current) =>
      current === migrationNotice ? { ...current, shown: true } : current,
    );
  }, [migrationNotice]);
  const dismissModelMigrationNotice = useCallback(() => setMigrationNotice(null), []);
  const observeDraftPermissionGrant = useCallback(
    (sourceSessionId: string, config: Partial<SessionConfigState>) => {
      if (sessionId !== null || !isCurrentScope() || stateRef.current.promotedSessionId) return;
      const previous = stateRef.current.observedConfig;
      const permissionGrantId = config.permissionGrant?.interactionId;
      if (
        previous?.sourceSessionId === sourceSessionId &&
        previous.permissionGrantId === permissionGrantId
      )
        return;
      const next = { ...stateRef.current, observedConfig: { sourceSessionId, permissionGrantId } };
      stateRef.current = next;
      setStoredState(next);
      // The draft had not observed authorization before, so the first send would carry the old mode and revoke full access; only consume new authorizations from the same source.
      if (previous?.sourceSessionId !== sourceSessionId || !permissionGrantId) return;
      const mode = submissionModeSchema.safeParse(config.mode);
      if (!mode.success || mode.data === "plan") return;
      logger.info("[v4-composer] The draft syncs the full-access authorization", {
        sourceSessionId,
        permissionGrantId,
        mode: mode.data,
      });
      updateComposerDraft((current) => ({ ...current, mode: mode.data }));
    },
    [sessionId, isCurrentScope, updateComposerDraft],
  );
  const captureAcceptedModelSelection = useCallback(
    (selection: ModelSelection, expectedSelection: ModelSelection = selection): (() => void) => {
      const original = stateRef.current.draft.modelSelection;
      const effective = draftConfigRef.current.modelSelection;
      // Object key order is not selection identity; when the protocol rebuilds the same selection the accepted write-back must not be lost because of it.
      if (
        effective?.providerId !== expectedSelection.providerId ||
        effective.modelId !== expectedSelection.modelId ||
        effective.options?.reasoningLevel !== expectedSelection.options?.reasoningLevel
      )
        return () => {};
      return () => {
        // The automatic correspondence is fixed only after this submission is accepted; an old ACK must not overwrite a new intent or new scope in between.
        if (
          stateRef.current.scopeKey !== scopeKey ||
          stateRef.current.draft.modelSelection !== original
        )
          return;
        updateComposerDraft((current) => ({ ...current, modelSelection: selection }));
      };
    },
    [scopeKey, updateComposerDraft],
  );
  const resolveInitialDraftConfig = useCallback((): Partial<SessionConfigState> | undefined => {
    if (!draftConfigRef.current.mode) return undefined;
    const config = { ...draftConfigRef.current };
    if (appFollowupMode) {
      config.followupMode = appFollowupMode;
    }
    return config;
  }, [appFollowupMode]);

  const stageComposerContent = useCallback(
    (content: Pick<V4ComposerDraft, "text" | "editorStateJson" | "mention">) => {
      // scopeKey is reused after A1 -> B -> A2; an old input callback must also check the identity of this mount.
      if (!isCurrentScope()) return;
      stagedContentRef.current = {
        scopeKey,
        incarnation,
        contentRevision: scopePersistenceTarget.contentRevision,
        content,
        baseDraft: stateRef.current.draft,
        persist: draftPersistenceRef.current,
      };
      bumpScopeContentRevision(scopePersistenceTarget);
      if (stateRef.current.promotedSessionId) {
        // Between first-send acceptance and the route switch it is still the same pane; this narrow window needs a synchronous owner update, to avoid render reading a ref.
        const nextDraft = {
          ...stateRef.current.draft,
          editorStateJson: undefined,
          mention: undefined,
          ...content,
        };
        const nextState = { ...stateRef.current, draft: nextDraft };
        stateRef.current = nextState;
        scopePersistenceTarget.baseDraft = nextDraft;
        scopePersistenceTarget.persist = draftPersistenceRef.current;
        setStoredState(nextState);
      }
    },
    [incarnation, isCurrentScope, scopeKey, scopePersistenceTarget],
  );
  const captureComposerContentLifecycleCommit = useCallback(() => {
    const target = scopePersistenceTarget;
    let active = true;
    return (content: Pick<V4ComposerDraft, "text" | "editorStateJson" | "mention">) => {
      if (!active) return;
      active = false;
      const draft = {
        ...target.baseDraft,
        editorStateJson: undefined,
        mention: undefined,
        ...content,
      };
      target.baseDraft = draft;
      bumpScopeContentRevision(target);
      target.persist(draft);
      const pending = stagedContentRef.current;
      if (pending?.scopeKey === target.scopeKey) stagedContentRef.current = null;
    };
  }, [bumpScopeContentRevision, scopePersistenceTarget]);
  const captureComposerSubmissionDraftTransaction = useCallback(
    (content: ComposerDraftContent): ComposerSubmissionDraftTransaction => {
      const target = scopePersistenceTarget;
      const submittedContent = {
        text: content.text,
        editorStateJson: content.editorStateJson,
        mention: content.mention,
      };
      const capturedRevision = target.contentRevision.current;
      let state: "captured" | "claimed" | "restored" | "finalized" = "captured";
      let claimedRevision: number | null = null;
      let restoredRevision: number | null = null;
      const isCurrent = () =>
        mountedRef.current &&
        stateRef.current.incarnation === target.incarnation &&
        stateRef.current.draft.text === target.baseDraft.text;
      const clearPending = () => {
        const pending = stagedContentRef.current;
        if (pending?.scopeKey === target.scopeKey && pending.incarnation === target.incarnation) {
          stagedContentRef.current = null;
        }
      };
      return {
        matchesTarget: (candidateScopeToken) => candidateScopeToken === target.incarnation,
        claim: () => {
          if (
            state !== "captured" ||
            !isCurrent() ||
            target.contentRevision.current !== capturedRevision
          ) {
            return false;
          }
          const claimedDraft = {
            ...target.baseDraft,
            text: "",
            editorStateJson: undefined,
            mention: undefined,
          };
          target.baseDraft = claimedDraft;
          bumpScopeContentRevision(target);
          claimedRevision = target.contentRevision.current;
          state = "claimed";
          target.persist(claimedDraft);
          // Root cause of the bug: the migration judgment looked only at whether the pane had switched to the formal session. When the rule arrived while the first send was in flight, the draft was still migrated:
          // the first message used the source model while the handoff to the new session got the target model; Recent was then written back to the source model by the receipt, and since the marker was already written,
          // that scope no longer migrates for this version. Once the draft is handed to sending, the migration source of this open is cleared, and afterwards nothing is judged and no marker written.
          const nextState = { ...stateRef.current, draft: claimedDraft, migration: undefined };
          stateRef.current = nextState;
          setStoredState(nextState);
          clearPending();
          return true;
        },
        restore: () => {
          if (state !== "claimed" || claimedRevision === null) {
            return { current: isCurrent(), applied: state === "restored" };
          }
          const current = isCurrent();
          const restored = target.contentRevision.current === claimedRevision;
          if (restored) {
            const restoredDraft = {
              ...target.baseDraft,
              ...submittedContent,
            };
            target.baseDraft = restoredDraft;
            bumpScopeContentRevision(target);
            restoredRevision = target.contentRevision.current;
            target.persist(restoredDraft);
            if (current) {
              const nextState = { ...stateRef.current, draft: restoredDraft };
              stateRef.current = nextState;
              setStoredState(nextState);
            }
            state = "restored";
          }
          clearPending();
          return { current, applied: restored };
        },
        release: () => {
          state = "finalized";
        },
        finalize: () => {
          // The ACK, the projection and the send Promise can arrive in any order; the transaction alone holds the settlement state, and side effects run only once.
          if (state === "finalized") return null;
          const current = isCurrent();
          const pending = stagedContentRef.current;
          if (pending?.scopeKey === target.scopeKey && pending.incarnation === target.incarnation) {
            target.baseDraft = {
              ...pending.baseDraft,
              editorStateJson: undefined,
              mention: undefined,
              ...pending.content,
            };
            bumpScopeContentRevision(target);
            target.persist(target.baseDraft);
            stagedContentRef.current = null;
            if (current) {
              const nextState = { ...stateRef.current, draft: target.baseDraft };
              stateRef.current = nextState;
              setStoredState(nextState);
            }
          }
          const expectedRevision =
            state === "claimed" ? claimedRevision : state === "restored" ? restoredRevision : null;
          const finalized =
            expectedRevision !== null && target.contentRevision.current === expectedRevision;
          if (finalized) {
            const finalizedDraft = {
              ...target.baseDraft,
              text: "",
              editorStateJson: undefined,
              mention: undefined,
            };
            target.baseDraft = finalizedDraft;
            bumpScopeContentRevision(target);
            target.persist(finalizedDraft);
            if (current) {
              const nextState = { ...stateRef.current, draft: finalizedDraft };
              stateRef.current = nextState;
              setStoredState(nextState);
            }
          }
          state = "finalized";
          clearPending();
          return { current, applied: finalized };
        },
      };
    },
    [bumpScopeContentRevision, scopePersistenceTarget],
  );
  const persistComposerContent = useCallback(
    (content: ComposerDraftContent) => {
      if (!isCurrentScope()) return;
      // Root cause of the bug: the 350ms autosave went through config setState, making the whole page, the Logo and the Timeline refresh together.
      // The body is still held by the editor and the existing staged buffer; a config change / send transaction still merges or settles it.
      stageComposerContent(content);
      persistDraft(mergeStagedContent(stateRef.current.draft));
    },
    [isCurrentScope, stageComposerContent, persistDraft, mergeStagedContent],
  );
  const updateComposerContent = useCallback(
    (content: Pick<V4ComposerDraft, "text" | "editorStateJson" | "mention">) => {
      updateComposerDraft((current) => ({
        ...current,
        editorStateJson: undefined,
        mention: undefined,
        ...content,
      }));
    },
    [updateComposerDraft],
  );
  const replaceComposerDraft = useCallback(
    (replacement: Omit<V4ComposerDraft, "updatedAt">) => {
      updateComposerDraft(() => ({ ...replacement, updatedAt: Date.now() }));
    },
    [updateComposerDraft],
  );

  const promoteComposerDraft = useCallback(
    (createdSessionId: string) => {
      if (!isCurrentScope() || scopeId !== V4_DRAFT_SCOPE_ROOT) return false;
      const targetSessionId = createdSessionId.trim();
      if (!targetSessionId) return false;
      // The first-send Snapshot can arrive late: an empty body only hands over the config in memory, and with new text the target is written first and then the source deleted.
      const draftForPromotion = mergeStagedContent(stateRef.current.draft);
      const written = persistV4ComposerDraft(
        workspacePath,
        workspaceIdentity,
        targetSessionId,
        draftForPromotion,
      );
      if (!written) return false;
      const staged = stagedContentRef.current;
      if (staged?.scopeKey === scopeKey) stagedContentRef.current = null;
      const next = {
        ...stateRef.current,
        draft: draftForPromotion,
        promotedSessionId: targetSessionId,
      };
      stateRef.current = next;
      const promotedPersistence = createDraftPersistence(targetSessionId);
      scopePersistenceTarget.baseDraft = draftForPromotion;
      scopePersistenceTarget.persist = promotedPersistence;
      draftPersistenceRef.current = promotedPersistence;
      setStoredState(next);
      clearV4ComposerDraft(workspacePath, workspaceIdentity, V4_DRAFT_SCOPE_ROOT, rootScope);
      return true;
    },
    [
      scopeId,
      isCurrentScope,
      mergeStagedContent,
      scopeKey,
      scopePersistenceTarget,
      workspaceIdentity,
      workspacePath,
      rootScope,
    ],
  );

  // ── Workspace catalog hydration (see the file header note) ──
  // Skip when the catalog is already ready (reload/broadcast/written by the last hydration); otherwise read the minimal workspace presentation.
  useEffect(() => {
    const isDraft = sessionId === null;
    const store = useSparkSessionStore.getState();
    const workspaceState = store.getWorkspaceState(workspacePath, workspaceIdentity);
    if (!agentStartupAllowed) {
      // V4 catalog hydration used to enter the RPC directly when there was no model; although the Host would not start the CLI,
      // the renderer still recorded the normal waiting state as a hydration error. Stay idle while readiness has not passed;
      // once the registry is ready a dependency change automatically re-enters this effect.
      store.setConfigOptionsStatus(workspacePath, "idle", workspaceIdentity);
      return;
    }
    const configOptions = workspaceState.configOptions ?? [];
    const hasModePresentation = configOptions.some(
      (option) => option.category === "mode" && option.type === "select",
    );
    const hasSlashCommandCatalog = workspaceState.slashCommands.length > 0;
    const shouldHydrateCatalog = shouldHydrateWorkspaceCatalog({
      configOptions,
      sessionId,
      slashCommands: workspaceState.slashCommands,
    });
    logger.debug("[v4-workspace-catalog] hydration check", {
      catalogScope: isDraft ? "draft" : "known-session",
      hasModePresentation,
      hasSlashCommandCatalog,
      flightInProgress: workspaceCatalogHydrationFlights.has(workspaceKey),
      configOptionsStatus: workspaceState.configOptionsStatus,
      workspaceKey,
    });
    const existingFlight = workspaceCatalogHydrationFlights.get(workspaceKey);
    if (existingFlight) {
      return;
    }
    if (!shouldHydrateCatalog) {
      return;
    }

    store.setConfigOptionsStatus(workspacePath, "loading", workspaceIdentity);
    const flight = prepareWorkspaceWithSparkSessionService({
      workspacePath,
      workspaceIdentity,
      provider: displayProvider,
      sparkSessionService,
    })
      .then((prepareResult) => {
        const baseOptions = prepareResult.configOptions ?? [];
        logger.debug("[v4-workspace-catalog] hydration done", {
          catalogScope: isDraft ? "draft" : "known-session",
          optionCount: baseOptions.length,
          slashCommandCount: prepareResult.slashCommands?.length ?? 0,
          modeCurrentValue: String(
            baseOptions.find((option) => option.category === "mode" && option.type === "select")
              ?.currentValue ?? "",
          ),
          workspaceKey,
        });
        const latest = useSparkSessionStore.getState();
        latest.setConfigOptions(workspacePath, baseOptions, workspaceIdentity);
        latest.setConfigOptionsStatus(workspacePath, "ready", workspaceIdentity);
        latest.setSlashCommands(
          workspacePath,
          prepareResult.slashCommands ?? [],
          workspaceIdentity,
        );
      })
      .catch((error) => {
        useSparkSessionStore
          .getState()
          .setConfigOptionsStatus(workspacePath, "error", workspaceIdentity);
        logger.warn(`[v4-workspace-catalog] Failed to hydrate the workspace folder: ${String(error)}`);
      })
      .finally(() => {
        workspaceCatalogHydrationFlights.delete(workspaceKey);
      });
    workspaceCatalogHydrationFlights.set(workspaceKey, flight);
  }, [
    agentStartupAllowed,
    displayProvider,
    sessionId,
    workspaceIdentity,
    workspaceKey,
    workspacePath,
    sparkSessionService,
  ]);

  const handleDraftSelectModel = useCallback(
    (modelProvider: string, model: string, reasoningLevel?: string) => {
      const modelId = modelProvider ? `${modelProvider}/${model}` : model;
      const parsedSelection = parseModelPickerValue(modelId);
      // Reason: after a tier change, before the resolution returns, the menu still uses the retained catalog of the same Host; reading only the ready view
      // would write the later active model selection as a no-tier intent and permanently display "—". The catalog is used only for model selection and does not let a submit through.
      const catalog =
        modelSelectionView ??
        (modelSelectionRead.state.status === "loading" ? modelSelectionRead.state.catalog : null);
      const modelSelection = reasoningLevel
        ? { ...parsedSelection, options: { reasoningLevel } }
        : catalog
          ? (completeNewModelSelection(catalog, parsedSelection) ?? parsedSelection)
          : parsedSelection;
      logger.debug("[v4-draft-config] select model", {
        modelProvider,
        model,
        modelId,
        modelSelectionProviderId: modelSelection.providerId,
        modelSelectionModelId: modelSelection.modelId,
        workspacePath,
        workspaceIdentity: workspaceIdentity ?? null,
      });
      updateDraftConfig((current) => applyDraftModelSelection(current, modelSelection));
    },
    [
      modelSelectionView,
      modelSelectionRead.state,
      updateDraftConfig,
      workspaceIdentity,
      workspacePath,
    ],
  );

  const handleDraftSelectThought = useCallback(
    (thought: string) => {
      updateDraftConfig((current) => {
        const providerId = current.modelSelection?.providerId ?? current.provider?.trim();
        const modelId = current.modelSelection?.modelId ?? current.model?.trim();
        if (!providerId || !modelId) return { ...current, thought };
        const reasoningLevel = thought.trim();
        return {
          ...current,
          modelSelection: {
            providerId,
            modelId,
            ...(reasoningLevel
              ? {
                  options: {
                    ...current.modelSelection?.options,
                    reasoningLevel,
                  },
                }
              : {}),
          },
          thought,
        };
      });
    },
    [updateDraftConfig],
  );

  const handleDraftSwitchMode = useCallback(
    (mode: string) => {
      if (mode === "plan" || mode === "plan-off") {
        updateComposerDraft((current) => ({
          ...current,
          mode: current.mode === "plan" ? "build" : (current.mode ?? "build"),
          planEnabled: mode === "plan",
        }));
        return;
      }
      // Mode and model belong to the same current scope; no global preference is written anymore, so other tasks cannot overwrite it in reverse.
      const parsed = submissionModeSchema.safeParse(mode);
      if (parsed.success)
        updateComposerDraft((current) => ({
          ...current,
          mode: parsed.data,
        }));
    },
    [updateComposerDraft],
  );

  const keepEditConfigOnExit = useCallback(
    (editScopeId: string) => {
      // Only recognize an edit scope that still exists; when the ACK is late and that scope has already been left, the original draft returned to must not be rewritten.
      if (editScopeId === scopeId && isComposerEditScopeId(scopeId))
        keptEditScopeKeyRef.current = scopeKey;
    },
    [scopeId, scopeKey],
  );

  return {
    modelSelectionRead,
    draftConfig,
    draftConfigRef,
    resolveInitialDraftConfig,
    composerDraft: draft,
    composerDraftScopeToken: incarnation,
    stageComposerContent,
    captureComposerContentLifecycleCommit,
    captureComposerSubmissionDraftTransaction,
    persistComposerContent,
    updateComposerContent,
    replaceComposerDraft,
    promoteComposerDraft,
    captureAcceptedModelSelection,
    handleDraftSelectModel,
    handleDraftSelectThought,
    handleDraftSwitchMode,
    keepEditConfigOnExit,
    observeDraftPermissionGrant,
    modelMigrationNotice: visibleMigrationNotice?.notice ?? null,
    markModelMigrationNoticeShown,
    dismissModelMigrationNotice,
  };
}

/** Swap the model and mode submitted in the edit state into the original draft; Plan and body still come from the original draft. */
function withKeptEditConfig(draft: V4ComposerDraft, edit: V4ComposerDraft | null): V4ComposerDraft {
  if (!edit) return draft;
  return {
    ...draft,
    ...(edit.modelSelection ? { modelSelection: edit.modelSelection } : {}),
    ...(edit.mode ? { mode: edit.mode } : {}),
  };
}

/** The draft config fragment of the createSession payload (returns an empty object when there is no selection, carrying no config key). */
export function buildDraftCreateConfigPayload(
  draftConfig: Partial<SessionConfigState>,
  appFollowupMode?: SessionConfigState["followupMode"] | null,
): { config?: Partial<SessionConfigState> } {
  const config: Partial<SessionConfigState> = { ...draftConfig };
  if (appFollowupMode) {
    config.followupMode = appFollowupMode;
  }
  return Object.keys(config).length > 0 ? { config } : {};
}

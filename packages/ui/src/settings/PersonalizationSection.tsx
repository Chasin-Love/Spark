import { useCallback, useEffect, useMemo } from "react";
import { create } from "zustand";
import type { ISettingService } from "@spark/services";
import { USER_INSTRUCTIONS_MAX_BYTES } from "@spark/shared";
import {
  TID_SETTINGS_PERSONALIZATION_CANCEL,
  TID_SETTINGS_PERSONALIZATION_EDITOR,
  TID_SETTINGS_PERSONALIZATION_SAVE,
  TID_SETTINGS_PERSONALIZATION_SIZE_HINT,
} from "@spark/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { SettingsFormActions } from "@/settings/SettingsFormActions.js";
import { SettingsFormTextarea } from "@/settings/SettingsFormTextarea.js";
import { logger } from "@/logger.js";

type PersonalizationSettingService = Pick<
  ISettingService,
  "getUserInstructions" | "saveUserInstructions"
>;

function countUtf8Bytes(content: string): number {
  return new TextEncoder().encode(content).length;
}

function formatKb(bytes: number): string {
  return `${Math.ceil(bytes / 1024)} KB`;
}

/**
 * The personalization form state is consolidated in a module-level store outside the component (review CR: when the section is switched away from while saving, the component unmounts,
 * the draft in state has no surviving owner, and after a write failure it could be neither retried nor copied).
 * - Unmounting does not deactivate: re-entering the section restores the draft and failed state, fulfilling the promise that "the draft stays in the editor after a save failure";
 * - Two-layer invalidation boundary: generation is bound to the service instance (Host connection) identity, and when the instance changes (Web remote control
 *   switching desktop/reconnecting) everything is reset and the in-flight callbacks of the old connection are invalidated, to avoid carrying A desktop's draft over to
 *   B desktop (a file path is not a cross-machine identity); loadRequestId marks each read, and a late old read
 *   (returning after a new read has started or a save has happened) must not overwrite the new draft and baseline - the service connection version and the
 *   read request version are different timing boundaries.
 */
interface PersonalizationDraftState {
  generation: number;
  loadRequestId: number;
  boundService: object | null;
  readState: "loading" | "ready" | "error";
  baseline: string;
  draft: string;
  saving: boolean;
  filePath: string | null;
  beginLoad: (service: object) => { generation: number; requestId: number };
  markLoadSuccess: (
    result: { content: string; filePath: string },
    generation: number,
    requestId: number,
  ) => void;
  markLoadError: (generation: number, requestId: number) => void;
  setDraft: (content: string) => void;
  beginSave: (generation: number) => void;
  endSaveSuccess: (content: string, generation: number) => void;
  endSaveFailure: (generation: number) => void;
}

const usePersonalizationDraftStore = create<PersonalizationDraftState>((set, get) => ({
  generation: 0,
  loadRequestId: 0,
  boundService: null,
  readState: "loading",
  baseline: "",
  draft: "",
  saving: false,
  filePath: null,
  beginLoad: (service) => {
    set((state) => ({
      ...(state.boundService === service
        ? state
        : {
            generation: state.generation + 1,
            boundService: service,
            readState: "loading" as const,
            baseline: "",
            draft: "",
            saving: false,
            filePath: null,
          }),
      loadRequestId: state.loadRequestId + 1,
    }));
    return { generation: get().generation, requestId: get().loadRequestId };
  },
  markLoadSuccess: (result, generation, requestId) =>
    set((state) => {
      if (state.generation !== generation || state.loadRequestId !== requestId) return state;
      // When the file has not been changed externally (still equals the baseline) and the draft has pending changes, keep using the draft;
      // when the file has changed (written externally/by another device), the file wins.
      const resumeDraft = state.draft !== state.baseline && result.content === state.baseline;
      return {
        readState: "ready",
        filePath: result.filePath,
        baseline: result.content,
        draft: resumeDraft ? state.draft : result.content,
        saving: state.saving,
      };
    }),
  markLoadError: (generation, requestId) =>
    set((state) =>
      state.generation !== generation || state.loadRequestId !== requestId
        ? state
        : { readState: "error", saving: false },
    ),
  setDraft: (content) => set({ draft: content }),
  // A save also invalidates in-flight reads: a read response may return later than the save landing on disk, and its content is an old snapshot,
  // and applying it would overwrite the saved new baseline and draft with old content.
  beginSave: (generation) =>
    set((state) =>
      state.generation !== generation
        ? state
        : { saving: true, loadRequestId: state.loadRequestId + 1 },
    ),
  endSaveSuccess: (content, generation) =>
    set((state) =>
      state.generation !== generation ? state : { saving: false, baseline: content },
    ),
  endSaveFailure: (generation) =>
    set((state) => (state.generation !== generation ? state : { saving: false })),
}));

/**
 * Personalization (user custom instructions) edit page, single level and direct: title (rendered by the framework) -> description -> an editor laid directly on the page.
 * The only source of truth is `~/.spark/AGENTS.md` (the CLI user-level default instructions, injected into all sessions).
 * The editor is rendered only for the desktop local entry (Web remote control gets local-side guidance and starts no reads or writes).
 * Explicit "Save/Cancel": Save is available only when dirty and under the limit, Cancel discards changes and restores the baseline; Ctrl/Cmd+S is equivalent to Save.
 * Form state lives in a module-level store, so after switching away from the section while saving, a failed-write draft can still be restored and retried.
 * Editing is disabled until the read succeeds (a retry entry on failure); when the content exceeds the Agent read limit (100KB), saving is blocked with a hint.
 * See the spec in docs/ui/settings-personalization.md.
 */
export function PersonalizationSection({
  settingService,
  isDesktop = false,
}: {
  settingService: PersonalizationSettingService;
  /** Editable only from the desktop local entry: the base services of a phone remote control may belong to a remote Source
   * (remoteWorkspaceServiceCollection registers the remote Source's settingService into that
   * workspace's service collection; a file path is not a cross-machine identity), and editing would write to the wrong machine. */
  isDesktop?: boolean;
}) {
  // Web remote control starts no personalization reads or writes and only gives local desktop guidance (same as the precedent of
  // WorkspaceFileSearchSection's workspace-less layering: return early, without mounting the service-resolution hook chain).
  if (!isDesktop) {
    return <LocalOnlyPersonalizationHint />;
  }
  return <DesktopPersonalizationEditor settingService={settingService} />;
}

function LocalOnlyPersonalizationHint() {
  const { intl } = useSparkIntl();
  return (
    <p className="text-ui-base leading-6 text-foreground-subtle">
      {intl.formatMessage({ id: "settings.personalization.localOnly" })}
    </p>
  );
}

function DesktopPersonalizationEditor({
  settingService,
}: {
  settingService: PersonalizationSettingService;
}) {
  const { intl } = useSparkIntl();
  const readState = usePersonalizationDraftStore((state) => state.readState);
  const baseline = usePersonalizationDraftStore((state) => state.baseline);
  const draft = usePersonalizationDraftStore((state) => state.draft);
  const saving = usePersonalizationDraftStore((state) => state.saving);
  const beginLoad = usePersonalizationDraftStore((state) => state.beginLoad);
  const markLoadSuccess = usePersonalizationDraftStore((state) => state.markLoadSuccess);
  const markLoadError = usePersonalizationDraftStore((state) => state.markLoadError);
  const setDraft = usePersonalizationDraftStore((state) => state.setDraft);
  const beginSave = usePersonalizationDraftStore((state) => state.beginSave);
  const endSaveSuccess = usePersonalizationDraftStore((state) => state.endSaveSuccess);
  const endSaveFailure = usePersonalizationDraftStore((state) => state.endSaveFailure);

  const load = useCallback(async () => {
    const { generation, requestId } = beginLoad(settingService);
    try {
      const result = await settingService.getUserInstructions();
      markLoadSuccess(result, generation, requestId);
    } catch (error) {
      // A read failure must not be treated as an empty file: when the baseline is missing, disable editing and offer a retry, otherwise user input cannot be saved safely.
      logger.warn("[PersonalizationSection] Failed to read the personalization instructions", {
        error: error instanceof Error ? error.message : String(error),
      });
      markLoadError(generation, requestId);
    }
  }, [beginLoad, markLoadError, markLoadSuccess, settingService]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = useCallback(async () => {
    const generation = usePersonalizationDraftStore.getState().generation;
    beginSave(generation);
    try {
      await settingService.saveUserInstructions(draft);
      endSaveSuccess(draft, generation);
      toast(intl.formatMessage({ id: "settings.personalization.saved" }));
    } catch (error) {
      // On failure the draft stays in the module-level store: even if the section is switched away from while saving (the component has unmounted), re-entering can still retry.
      endSaveFailure(generation);
      logger.warn("[PersonalizationSection] Failed to save the personalization instructions", {
        error: error instanceof Error ? error.message : String(error),
      });
      toast(intl.formatMessage({ id: "settings.personalization.saveFailed" }));
    }
  }, [beginSave, draft, endSaveFailure, endSaveSuccess, intl, settingService]);

  const draftBytes = useMemo(() => countUtf8Bytes(draft), [draft]);
  const overLimit = draftBytes > USER_INSTRUCTIONS_MAX_BYTES;
  const dirty = readState === "ready" && draft !== baseline;
  const canSave = dirty && !overLimit && !saving;

  return (
    // The editor is laid directly on the page background (same as the reference UI); instructions are natural language, so no monospace font.
    <div className="space-y-4">
      <p className="text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "settings.personalization.description" })}
      </p>
      {readState === "error" ? (
        <div className="space-y-2">
          <p className="text-ui-base text-foreground-subtle">
            {intl.formatMessage({ id: "settings.personalization.loadFailed" })}
          </p>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            {intl.formatMessage({ id: "common.retry" })}
          </Button>
        </div>
      ) : null}
      {/* The border-input of the base Textarea is white in the light theme (invisible on a white background), so it uses
          the border-input-border of SettingsFormTextarea instead: a clear gray outline in every theme.
          Disabled until the read succeeds: without a baseline the dirty state cannot be judged, and the save gate should not let it through. */}
      <SettingsFormTextarea
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          // Ctrl/Cmd+S is equivalent to the Save button (and also blocks the browser "Save page" dialog); the gating is the same as the button.
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
            event.preventDefault();
            if (canSave) {
              void handleSave();
            }
          }
        }}
        spellCheck={false}
        disabled={readState !== "ready" || saving}
        className="min-h-64 w-full text-ui-base"
        placeholder={intl.formatMessage({ id: "settings.personalization.placeholder" })}
        aria-label={intl.formatMessage({ id: "settings.personalization.editorLabel" })}
        data-testid={TID_SETTINGS_PERSONALIZATION_EDITOR}
      />
      <div className="flex items-start justify-between gap-3">
        {overLimit ? (
          <p
            className="text-ui-base text-destructive"
            data-testid={TID_SETTINGS_PERSONALIZATION_SIZE_HINT}
          >
            {intl.formatMessage({ id: "settings.personalization.sizeOverLimit" })}
          </p>
        ) : (
          <span />
        )}
        <span
          className={`text-ui-sm ${overLimit ? "text-destructive" : "text-foreground-subtlest"}`}
        >
          {intl.formatMessage(
            { id: "settings.personalization.sizeCount" },
            {
              used: formatKb(draftBytes),
              limit: formatKb(USER_INSTRUCTIONS_MAX_BYTES),
            },
          )}
        </span>
      </div>
      <SettingsFormActions>
        <Button
          size="lg"
          disabled={!canSave}
          onClick={() => void handleSave()}
          data-testid={TID_SETTINGS_PERSONALIZATION_SAVE}
        >
          {intl.formatMessage({ id: "common.save" })}
        </Button>
        <Button
          variant="ghost"
          size="lg"
          disabled={!dirty || saving}
          onClick={() => setDraft(baseline)}
          data-testid={TID_SETTINGS_PERSONALIZATION_CANCEL}
        >
          {intl.formatMessage({ id: "common.cancel" })}
        </Button>
        {dirty && !overLimit ? (
          <span className="self-center text-ui-base text-foreground-subtle">
            {intl.formatMessage({ id: "settings.personalization.unsaved" })}
          </span>
        ) : null}
      </SettingsFormActions>
    </div>
  );
}

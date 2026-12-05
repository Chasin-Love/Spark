import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  GitBranchMutationResult,
  GitLocalBranchListResult,
  GitRepositorySummary,
} from "@spark/shared";
import { toast } from "@/components/ui/toast.js";
import {
  buildGitBranchAutoCommitMessage,
  getPrimaryGitBranchIssue,
  resolveGitBranchIssueMessageId,
  resolveGitBranchSuccessMessageId,
  summarizeGitBranchIssuePaths,
} from "@/git-branch-switcher/display.js";
import {
  buildGitBranchSwitchAssistState,
  formatGitBranchIssuePathList,
  hasGitCommitIdentity,
  type GitBranchSwitchAssistDialogStep,
  type GitBranchSwitchAssistState,
} from "@/git-branch-switcher/switchAssist.js";
import { useServices } from "@/hooks/useServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { getErrorMessage } from "@/lib/errorMessage.js";
import { logger } from "@/logger.js";

interface UseGitBranchSwitcherOptions {
  workspacePath: string;
  scopeKey?: string;
  // gitSummary is the real source of HEAD (fed back live by the file watcher). Its current branch/HEAD type is passed in,
  // to discard a possibly stale local branch snapshot when the underlying HEAD changes.
  currentBranchName: string | null;
  headRefType: GitRepositorySummary["headRefType"];
  onRefreshGit: () => void;
}

export function useGitBranchSwitcher({
  workspacePath,
  scopeKey = workspacePath,
  currentBranchName,
  headRefType,
  onRefreshGit,
}: UseGitBranchSwitcherOptions) {
  const { gitService } = useServices();
  const { intl, locale } = useSparkIntl();
  const numberFormatter = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const scope = useMemo(() => ({ scopeKey, workspacePath }), [scopeKey, workspacePath]);
  const activeScopeRef = useRef<object | null>(scope);
  activeScopeRef.current = scope;
  const isCurrentScope = useCallback(() => activeScopeRef.current === scope, [scope]);
  useEffect(() => {
    activeScopeRef.current = scope;
    return () => {
      if (activeScopeRef.current === scope) activeScopeRef.current = null;
    };
  }, [scope]);
  const [open, setOpen] = useState(false);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [createBranchName, setCreateBranchName] = useState("");
  const [commitMessage, setCommitMessage] = useState("");
  const [commitError, setCommitError] = useState<string | null>(null);
  const [switchAssistStep, setSwitchAssistStep] = useState<GitBranchSwitchAssistDialogStep | null>(
    null,
  );
  const [switchAssistState, setSwitchAssistState] = useState<GitBranchSwitchAssistState | null>(
    null,
  );
  const [branchesResult, setBranchesResult] = useState<GitLocalBranchListResult | null>(null);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [mutationPending, setMutationPending] = useState(false);

  const [renderedScope, setRenderedScope] = useState(scope);
  if (renderedScope !== scope) {
    // Only reset the Git state; the Composer must not be rebuilt with a key wrapping the session content; old async responses are rejected by the scope identity.
    setRenderedScope(scope);
    setOpen(false);
    setCreateDialogOpen(false);
    setCreateBranchName("");
    setCommitMessage("");
    setCommitError(null);
    setSwitchAssistStep(null);
    setSwitchAssistState(null);
    setBranchesResult(null);
    setLoadingBranches(false);
    setMutationPending(false);
  }

  const resetSwitchAssistState = useCallback(() => {
    setSwitchAssistStep(null);
    setSwitchAssistState(null);
    setCommitMessage("");
    setCommitError(null);
  }, []);

  const loadBranches = useCallback(async () => {
    setLoadingBranches(true);

    try {
      const nextResult = await gitService.getLocalBranches({ workspacePath });
      if (isCurrentScope()) setBranchesResult(nextResult);
    } catch (error: unknown) {
      if (!isCurrentScope()) return;
      const message = getErrorMessage(error);
      logger.warn("[GitBranchSwitcher] Failed to read the local branches", {
        workspacePath,
        error: message,
      });
      toast(
        intl.formatMessage({ id: "git.branchSwitcher.error.requestFailed" }, { error: message }),
      );
    } finally {
      if (isCurrentScope()) setLoadingBranches(false);
    }
  }, [gitService, intl, workspacePath, isCurrentScope]);

  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    // Key business logic: once the HEAD of gitSummary changes (for example an external command switches branch, or the watcher feeds back live),
    // discard the local branch snapshot cached when the dropdown was last expanded, so the bottom branch label falls back to gitSummary.branchName.
    // Otherwise the old value of branchesResult.currentBranchName would cover the real branch name for a long time, showing "switched but unchanged".
    // Note: only the local UI state is reset here, and no refresh / RPC is triggered, to avoid reintroducing a refresh<->watcher self-excitation loop.
    if (openRef.current) {
      // While the dropdown is expanded it is showing the live list, so it is not cleared to avoid list flicker; after it closes, the next expansion fetches again through loadBranches.
      return;
    }
    setBranchesResult(null);
  }, [currentBranchName, headRefType]);

  useEffect(() => {
    if (!open) {
      return;
    }

    // Key business logic: the branch list is re-read on every expansion, so that after a successful switch the old snapshot from the last open is not reused.
    void loadBranches();
  }, [loadBranches, open]);

  const notifyMutationFailure = useCallback(
    (result: GitBranchMutationResult) => {
      const issue = getPrimaryGitBranchIssue(result.issues);
      const messageId = resolveGitBranchIssueMessageId(issue);
      if (!issue) {
        toast(intl.formatMessage({ id: "git.branchSwitcher.error.unknown" }));
        return;
      }

      if (messageId) {
        const { visiblePaths, remainingCount } = summarizeGitBranchIssuePaths(issue.paths);
        const extraPaths =
          remainingCount > 0
            ? intl.formatMessage(
                { id: "git.branchSwitcher.error.moreFiles" },
                { count: numberFormatter.format(remainingCount) },
              )
            : "";
        toast(
          intl.formatMessage(
            { id: messageId },
            {
              branchName: issue.detail ?? result.branchName ?? "",
              paths: formatGitBranchIssuePathList(locale, visiblePaths),
              extraPaths,
            },
          ),
        );
        return;
      }

      const fallbackMessage = issue.detail?.trim() || issue.message.trim();
      toast(
        fallbackMessage.length > 0
          ? fallbackMessage
          : intl.formatMessage({ id: "git.branchSwitcher.error.unknown" }),
      );
    },
    [intl, locale, numberFormatter],
  );

  const prepareSwitchAssistState = useCallback(
    async (result: GitBranchMutationResult): Promise<boolean> => {
      const nextSwitchAssistState = await buildGitBranchSwitchAssistState({
        gitService,
        workspacePath,
        result,
      });
      if (!isCurrentScope()) return true;
      if (!nextSwitchAssistState) {
        return false;
      }

      // Key business logic: an overwrite-type block no longer toasts directly, and becomes a "failure card -> commit -> automatic retry of the switch" flow.
      // This way the user first sees the files really affected, and then decides whether to commit the current changes and continue.
      setOpen(false);
      setCreateDialogOpen(false);
      setCommitError(null);
      setCommitMessage("");
      setSwitchAssistState(nextSwitchAssistState);
      setSwitchAssistStep("blocked");
      return true;
    },
    [gitService, workspacePath, isCurrentScope],
  );

  const handleMutationResult = useCallback(
    async (result: GitBranchMutationResult, actionLabel: string) => {
      if (!isCurrentScope()) return;
      if (!result.ok) {
        logger.warn("[GitBranchSwitcher] The branch change was blocked", {
          workspacePath,
          action: result.action,
          branchName: result.branchName,
          issues: result.issues.map((issue) => issue.code),
        });
        if (await prepareSwitchAssistState(result)) {
          return;
        }
        if (isCurrentScope()) notifyMutationFailure(result);
        return;
      }

      const successMessageId = resolveGitBranchSuccessMessageId(result);
      if (successMessageId && result.branchName) {
        toast(intl.formatMessage({ id: successMessageId }, { branchName: result.branchName }));
      }

      logger.info(`[GitBranchSwitcher] ${actionLabel} succeeded`, {
        workspacePath,
        branchName: result.branchName,
        action: result.action,
        didChange: result.didChange,
        created: result.created,
      });

      setOpen(false);
      setCreateDialogOpen(false);
      setCreateBranchName("");
      resetSwitchAssistState();
      setBranchesResult((current) =>
        current
          ? {
              ...current,
              currentBranchName: result.summary.branchName,
              headRefType: result.summary.headRefType,
              branches: current.branches.map((branch) => ({
                ...branch,
                isCurrent:
                  result.summary.branchName !== null && branch.name === result.summary.branchName,
              })),
            }
          : current,
      );
      // Key business logic: the global Git state is refreshed only when a branch change really happens.
      // A no-op such as switching to the current branch is already a success result, and there is no need to trigger an extra re-pull.
      if (result.didChange || result.created) {
        onRefreshGit();
      }
    },
    [
      intl,
      notifyMutationFailure,
      onRefreshGit,
      prepareSwitchAssistState,
      isCurrentScope,
      resetSwitchAssistState,
      workspacePath,
    ],
  );

  const switchBranch = useCallback(
    async (targetBranchName: string) => {
      setOpen(false);
      setMutationPending(true);

      try {
        const result = await gitService.switchBranch({
          workspacePath,
          targetBranchName,
        });
        await handleMutationResult(result, "Switch branch");
      } catch (error: unknown) {
        if (!isCurrentScope()) return;
        const message = getErrorMessage(error);
        logger.warn("[GitBranchSwitcher] The switch branch request failed", {
          workspacePath,
          targetBranchName,
          error: message,
        });
        toast(
          intl.formatMessage({ id: "git.branchSwitcher.error.requestFailed" }, { error: message }),
        );
      } finally {
        if (isCurrentScope()) setMutationPending(false);
      }
    },
    [gitService, handleMutationResult, intl, workspacePath, isCurrentScope],
  );

  const createBranchAndSwitch = useCallback(async () => {
    const branchName = createBranchName.trim();
    if (branchName.length === 0) {
      toast(intl.formatMessage({ id: "git.branchSwitcher.error.invalidBranchName" }));
      return;
    }

    setMutationPending(true);

    try {
      const result = await gitService.createBranchAndSwitch({
        workspacePath,
        branchName,
      });
      await handleMutationResult(result, "Create and switch branch");
    } catch (error: unknown) {
      if (!isCurrentScope()) return;
      const message = getErrorMessage(error);
      logger.warn("[GitBranchSwitcher] The create and switch branch request failed", {
        workspacePath,
        branchName,
        error: message,
      });
      toast(
        intl.formatMessage({ id: "git.branchSwitcher.error.requestFailed" }, { error: message }),
      );
    } finally {
      if (isCurrentScope()) setMutationPending(false);
    }
  }, [createBranchName, gitService, handleMutationResult, intl, workspacePath, isCurrentScope]);

  const openSwitchCommitDialog = useCallback(() => {
    setCommitError(null);
    setSwitchAssistStep("commit");
  }, []);

  const closeSwitchAssistDialog = useCallback(() => {
    resetSwitchAssistState();
  }, [resetSwitchAssistState]);

  const commitAndSwitchBranch = useCallback(async () => {
    if (!switchAssistState) {
      return;
    }

    if (!hasGitCommitIdentity(switchAssistState.identity)) {
      setCommitError(
        intl.formatMessage({
          id: "git.branchSwitcher.commitDialog.identityMissing",
        }),
      );
      return;
    }

    const nextCommitMessage =
      commitMessage.trim() || buildGitBranchAutoCommitMessage(switchAssistState.targetBranchName);

    setCommitError(null);
    setMutationPending(true);

    try {
      logger.info("[GitBranchSwitcher] Started committing and retrying the branch switch", {
        workspacePath,
        targetBranchName: switchAssistState.targetBranchName,
        stagedPathCount: switchAssistState.stagePaths.length,
      });

      if (switchAssistState.stagePaths.length > 0) {
        await gitService.stagePaths({
          workspacePath,
          paths: switchAssistState.stagePaths,
        });
      }
      await gitService.commit({
        workspacePath,
        message: nextCommitMessage,
      });
      // A confirmed Git operation keeps completing in the source directory; after switching away, the new session is not refreshed, and the result is not written back into the new scope.
      if (isCurrentScope()) onRefreshGit();

      const result = await gitService.switchBranch({
        workspacePath,
        targetBranchName: switchAssistState.targetBranchName,
      });
      await handleMutationResult(result, "Switch branch after commit");
    } catch (error: unknown) {
      if (!isCurrentScope()) return;
      const message = getErrorMessage(error);
      logger.warn("[GitBranchSwitcher] Failed to commit and switch the branch", {
        workspacePath,
        targetBranchName: switchAssistState.targetBranchName,
        error: message,
      });
      setCommitError(
        intl.formatMessage(
          { id: "git.branchSwitcher.commitDialog.error.requestFailed" },
          { error: message },
        ),
      );
    } finally {
      if (isCurrentScope()) setMutationPending(false);
    }
  }, [
    commitMessage,
    gitService,
    handleMutationResult,
    isCurrentScope,
    intl,
    onRefreshGit,
    switchAssistState,
    workspacePath,
  ]);

  return {
    open,
    setOpen,
    createDialogOpen,
    setCreateDialogOpen,
    createBranchName,
    setCreateBranchName,
    commitMessage,
    setCommitMessage,
    commitError,
    switchAssistStep,
    switchAssistState,
    branchesResult,
    loadingBranches,
    mutationPending,
    switchBranch,
    createBranchAndSwitch,
    openSwitchCommitDialog,
    closeSwitchAssistDialog,
    commitAndSwitchBranch,
  };
}

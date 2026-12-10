import { useEffect, useRef, useState } from "react";
import type { AppSettings } from "@spark/shared";
import type { useOnboardingRecordService } from "@/hooks/useOnboardingRecordService.js";
import { logger } from "@/logger.js";

/**
 * Onboarding trigger judgment: needsOnboarding=true when the current user has no entry in the local record (null means the async
 * judgment is in progress).
 *
 * Fallback semantics (docs/onboarding-record-spec.md §6, second revision of 2026-10): timeout, rejection, and
 * the record service being unavailable are all conservatively judged false: a failure only means "result unknown", and the user must not be disturbed on that basis. The old implementation
 * fell back to the settings judgment (!onboardingOccupation), which would misjudge an old user who never filled in onboarding as needing onboarding
 * (a live dev case: the judgment at the moment of login ran earlier than the task index backfill, shouldOnboard returned true and wrongly popped it up for an old user;
 * the settings fallback was a second entry of the same conflict). A truly new user in a failure scenario at worst gets the popup one launch later; once the real result
 * arrives it overrides as usual. The 3-second release budget is separated from judgment rounds: the deadline is set in the first undecided judgment round and shared across rounds
 * (a rerun triggered by an identity change uses only the remaining budget); once a judgment result is produced the budget ends, and when a result already exists the timeout fallback
 * of later rounds no longer takes effect.
 *
 * Returns [needsOnboarding, markOnboarded]: markOnboarded sets the judgment to false after onboarding saves successfully
 * (the record has been written to disk, and this session no longer triggers it).
 */
export function useOnboardingTrigger(options: {
  onboardingRecord: ReturnType<typeof useOnboardingRecordService>;
  userId: string | null;
  loadDeviceMid: () => string;
  update: (patch: Partial<AppSettings>) => Promise<void>;
}): [boolean | null, () => void] {
  const { onboardingRecord, userId, loadDeviceMid, update } = options;
  const [needsOnboarding, setNeedsOnboarding] = useState<boolean | null>(null);
  // Records the userId at the last judgment; backfill happens only after the identity actually changes (see the backfill condition below).
  const lastSyncedUserIdRef = useRef<string | null | undefined>(undefined);
  // State mirror: the timeout callback reads "whether a judgment result has been produced", avoiding the closure capturing stale state.
  const needsOnboardingRef = useRef<boolean | null>(null);
  needsOnboardingRef.current = needsOnboarding;
  // The release budget (deadline) is separated from judgment rounds: when a userId/service instance change triggers a rerun only the remaining budget is used,
  // the main UI's blocking time is not granted again; once a judgment result is produced the budget ends, and when a result already exists the timeout fallback of later rounds
  // no longer takes effect: it must not flip the main UI that has been released or an onboarding in progress.
  const releaseDeadlineRef = useRef<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    // When the service is unavailable (old test double / an unregistered host) it conservatively judges no onboarding: an old user is certainly not prompted,
    // and a truly new user gets the popup on the next launch after the assembly is fixed, or goes through the manual entry on the settings page.
    if (!onboardingRecord) {
      setNeedsOnboarding(false);
      return;
    }
    // shouldOnboard goes through RPC, and when the host does not carry the onboarding-record channel the call hangs,
    // and rendering null during the judgment would block the main UI of a suspected first-run user into a black screen, so a 3-second fallback release is kept.
    // A timeout conservatively judges "no onboarding": a timeout only means "result unknown", and the user must not be disturbed on that basis (a truly new user's onboarding follows
    // the real result and pops up later, and the main UI going first for a few seconds is an acceptable cost).
    if (needsOnboardingRef.current === null) {
      releaseDeadlineRef.current ??= Date.now() + 3000;
    }
    const deadline = releaseDeadlineRef.current;
    const timeout =
      deadline === null
        ? null
        : setTimeout(
            () => {
              if (cancelled || needsOnboardingRef.current !== null) return;
              releaseDeadlineRef.current = null;
              logger.warn("[occupation-onboarding] shouldOnboard timed out, conservatively deciding not to onboard");
              setNeedsOnboarding(false);
            },
            Math.max(0, deadline - Date.now()),
          );
    // Login claim goes first: onboarding answered while not logged in (the null entry) is handed over to the current logged-in user, so the same person is not onboarded twice.
    // It must be awaited to completion before judging, otherwise shouldOnboard would read the file from before the claim and wrongly judge that onboarding is needed.
    onboardingRecord
      .claimAnonymousRecord()
      .catch((cause: unknown) => {
        logger.warn("[occupation-onboarding] Failed to claim the anonymous onboarding record", { error: String(cause) });
      })
      .then(() => onboardingRecord.shouldOnboard(loadDeviceMid()))
      .then(
        (result) => {
          if (!cancelled) {
            releaseDeadlineRef.current = null;
            setNeedsOnboarding(result);
          }
          // Restore that user's preferences when switching accounts: settings is not per user, and after A finishes, B triggering onboarding would push settings to
          // B's answers; when switching back to A it backfills from the record's most recent answers. A sync failure leaves only a log.
          // Backfill only when "the last one was a non-empty different identity" (direct A→B switch, B→logout). null→id does not backfill: startup OAuth
          // restore and a login during runtime share this sequence and cannot be told apart, so it is better to backfill less: manual changes are already written back by each entry to
          // the record (record = latest preference), and a missing backfill affects only edge scenarios such as "logging into an old account after the apikey state".
          const previousUserId = lastSyncedUserIdRef.current;
          lastSyncedUserIdRef.current = userId;
          if (!cancelled && !result && previousUserId != null && previousUserId !== userId) {
            void onboardingRecord
              .syncSettingsFromRecord()
              .then((patch) => {
                if (cancelled || !patch) return;
                return update(patch);
              })
              .catch((cause: unknown) => {
                logger.warn("[occupation-onboarding] Failed to sync the preference from the record", {
                  error: String(cause),
                });
              });
          }
        },
        (cause) => {
          // A judgment failure only means "result unknown", and conservatively judges no onboarding: the old implementation fell back to the settings judgment
          // (!onboardingOccupation), and an old user who never filled in onboarding would be wrongly prompted, which conflicts with "an old user is certainly
          // not prompted", and on failure the credibility of the settings snapshot is likewise doubtful.
          logger.warn("[occupation-onboarding] The shouldOnboard check failed, conservatively deciding not to onboard", {
            error: String(cause),
          });
          if (!cancelled) {
            releaseDeadlineRef.current = null;
            setNeedsOnboarding(false);
          }
        },
      )
      .finally(() => {
        if (timeout !== null) clearTimeout(timeout);
      });
    return () => {
      cancelled = true;
      if (timeout !== null) clearTimeout(timeout);
    };
    // Rerun condition = the judging context (service instance / identity / device id); a rerun only refreshes the judging context and does not reset
    // the release budget (see releaseDeadlineRef). It does not depend on settings: settings no longer take part in eligibility judgment
    // (spec §6), and are used by the caller only for the UI release of "existing users go straight to the main UI without waiting for the judgment".
  }, [onboardingRecord, userId, loadDeviceMid]);
  return [
    needsOnboarding,
    () => {
      // When the user finishes onboarding and saves successfully, a judgment result is produced and the release budget ends, preventing a leftover round's fallback from flipping it.
      releaseDeadlineRef.current = null;
      setNeedsOnboarding(false);
    },
  ];
}

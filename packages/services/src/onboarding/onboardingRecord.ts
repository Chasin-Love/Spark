import type {
  OnboardingRecordEntry,
  OnboardingRecordEntryInput,
  OnboardingRecordFile,
  OnboardingDecision,
} from "@spark/shared";
import { ServiceChannels, type AppSettings } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

/** The field range of settings backfilled from the record when the login state changes (settings is still the only runtime source of truth). */
export interface OnboardingSettingsSyncPatch {
  onboardingOccupation?: AppSettingsPatchOccupation;
  proactiveSuggestionsEnabled?: boolean;
  memoryEnabled?: boolean;
}

type AppSettingsPatchOccupation = NonNullable<AppSettings["onboardingOccupation"]>;

export interface IOnboardingRecordService {
  /**
   * Append an onboarding completion record. When the file does not exist, create it and fix deviceMid (afterwards the value in the file prevails);
   * userId is filled in by the service internally from the current login state, and the caller does not pass it.
   */
  appendRecord(deviceMid: string, entry: OnboardingRecordEntryInput): Promise<void>;
  /** Trigger judgment: true when the current user (login -> userId; apikey/not logged in -> null) has no matching record or the file does not exist. */
  shouldOnboard(deviceMid: string): Promise<boolean>;
  /** Persist dismissed when the user closes the first-run onboarding; a no-op when an answer already exists. */
  dismissOnboarding(deviceMid: string): Promise<void>;
  /**
   * Login claim: when the current userId has no entry but an anonymous (null) entry exists, hand the null entry over to that userId
   * (rewrite rather than copy, to avoid the same onboarding action producing two entries that pollute upload statistics). So the same person who 'answers once while logged out and then logs in'
   * is no longer treated as a new user and onboarded again; triggering onboarding again after the anonymous state loses its record is expected.
   * When not logged in (userId=null) or an entry already exists, it is an idempotent no-op.
   */
  claimAnonymousRecord(): Promise<void>;
  /** The current user's most recent answer (used to prefill when onboarding reopens); returns null when there is no record. */
  getLatestEntry(): Promise<OnboardingRecordEntry | null>;
  /**
   * Sync the current user's most recent answer in the record back to settings (on switching accounts, restore that user's occupation/preferences,
   * and the recommendation area content switches with it). Fields recorded as null on a skipped page are backfilled with conservative defaults (occupation other, preference off),
   * consistent with onboarding skip behavior; when the user has no record, settings is not changed.
   */
  syncSettingsFromRecord(): Promise<OnboardingSettingsSyncPatch | null>;
  /**
   * After the user manually changes preferences, write back to the record in reverse (the record stays 'that user's latest preferences',
   * consistent with the settings manual entry, so an account-switch sync does not revive a switch that was turned off). Ignored when the current user has no entry.
   */
  updateRecordPreferences(
    patch: Partial<
      Pick<OnboardingRecordEntryInput, "memoryEnabled" | "proactiveSuggestionsEnabled">
    >,
  ): Promise<void>;
  /** Read the whole record file (used by later upload to the server); returns null when the file does not exist. */
  getRecords(): Promise<OnboardingRecordFile | null>;
  /** Delete the record file (for debugging). */
  clearRecords(): Promise<void>;
}

/** Factory input: userId resolution is injected (formal assembly uses oauthCredentialRepo, tests use a stub). */
export interface CreateOnboardingRecordServiceOptions {
  loadUserId: () => Promise<string | null>;
  hasExistingLocalTask: () => Promise<boolean>;
}

export type OnboardingRecordServiceFactory = (
  options: CreateOnboardingRecordServiceOptions,
) => IOnboardingRecordService;

export const IOnboardingRecordService = createServiceDescriptor<IOnboardingRecordService>(
  ServiceChannels.OnboardingRecord,
);

export type {
  OnboardingDecision,
  OnboardingRecordEntry,
  OnboardingRecordEntryInput,
  OnboardingRecordFile,
};

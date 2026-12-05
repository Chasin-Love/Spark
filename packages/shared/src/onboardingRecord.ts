import { z } from "zod";

/**
 * The Onboarding completion record (three-step wizard: occupation / mode / preferences).
 *
 * Design constraints:
 * - an independent local JSON (~/.spark/v2/onboarding-record.json), not mixed into AppSettings;
 * - deviceMid is the device anchor, and entries supports multiple userIds (multi-user login) and null (apikey / not logged in);
 * - uploadState reserves for later upload to the server: pending -> uploaded;
 * - a skip is an explicit answer: when a page is skipped the field records null, distinguished from 'explicitly chose a value'.
 */

/** occupation uses a non-empty string rather than an enum: the occupation list will evolve, and old records must not fail validation because an enum narrowed. */
export const onboardingOccupationSchema = z.string().min(1).nullable();

export const onboardingInterfaceModeSchema = z.enum(["coding", "office"]).nullable();

export const onboardingRecordEntrySchema = z.object({
  userId: z.string().min(1).nullable(),
  occupation: onboardingOccupationSchema,
  interfaceMode: onboardingInterfaceModeSchema,
  memoryEnabled: z.boolean().nullable(),
  proactiveSuggestionsEnabled: z.boolean().nullable(),
  completedAt: z.string().min(1),
  uploadState: z.literal("pending"),
});

export const onboardingDecisionSchema = z.object({
  userId: z.string().min(1).nullable(),
  status: z.enum(["dismissed", "existing_local_user"]),
  reason: z.enum(["user_closed", "existing_local_task"]),
  decidedAt: z.string().min(1),
});

const onboardingRecordFileV1Schema = z.object({
  version: z.literal(1),
  deviceMid: z.string().min(1),
  entries: z.array(onboardingRecordEntrySchema),
});

const onboardingRecordFileV2Schema = z.object({
  version: z.literal(2),
  deviceMid: z.string().min(1),
  entries: z.array(onboardingRecordEntrySchema),
  decisions: z.array(onboardingDecisionSchema),
});

/** v1 needs no startup migration; empty decisions are filled in on read, and it naturally lands as v2 on later business writes. */
export const onboardingRecordFileSchema = z
  .union([onboardingRecordFileV1Schema, onboardingRecordFileV2Schema])
  .transform((file) =>
    file.version === 1 ? { ...file, version: 2 as const, decisions: [] } : file,
  );

export type OnboardingRecordEntry = z.infer<typeof onboardingRecordEntrySchema>;
export type OnboardingDecision = z.infer<typeof onboardingDecisionSchema>;

/** The input of appendRecord: userId is filled in by the server (host), and the caller does not pass it. */
export type OnboardingRecordEntryInput = Omit<OnboardingRecordEntry, "userId" | "uploadState">;

export type OnboardingRecordFile = z.infer<typeof onboardingRecordFileSchema>;

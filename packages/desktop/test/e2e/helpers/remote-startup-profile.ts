import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { onboardingRecordFileSchema } from "@spark/shared";

/** Remote scenarios start from an isolated account that has finished onboarding; navigation-specific cases still go through their own real onboarding chain. */
export async function seedRemoteOnboardingFixture(options: {
  enabled: boolean;
  specs: readonly string[];
  appConfigDir: string;
  userId: string;
}): Promise<void> {
  if (
    !options.enabled ||
    options.specs.some((spec) =>
      spec.endsWith("conversation-session-rpn-project-navigation.test.ts"),
    )
  )
    return;

  // Only filling setting.json is not enough to complete the new onboarding; the product judges by independent records and the current userId.
  // Keep the anonymous entry for a live account login to claim; do not forge a real account or bypass the service's claim rules.
  const record = onboardingRecordFileSchema.parse({
    version: 1,
    deviceMid: "zcode-remote-e2e-device",
    entries: [options.userId, null].map((userId) => ({
      userId,
      occupation: "developer",
      interfaceMode: "coding",
      memoryEnabled: false,
      proactiveSuggestionsEnabled: false,
      completedAt: new Date().toISOString(),
      uploadState: "pending",
    })),
  });
  await mkdir(options.appConfigDir, { recursive: true });
  await writeFile(
    join(options.appConfigDir, "onboarding-record.json"),
    JSON.stringify(record, null, 2),
  );
  const settingsPath = join(options.appConfigDir, "setting.json");
  const settings = await readFile(settingsPath, "utf8").then(
    (contents) => JSON.parse(contents),
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return {};
    },
  );
  await writeFile(
    settingsPath,
    JSON.stringify(
      {
        ...settings,
        onboardingOccupation: "developer",
        memoryEnabled: false,
        proactiveSuggestionsEnabled: false,
      },
      null,
      2,
    ),
  );
}

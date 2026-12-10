import type { ISettingService } from "@spark/services";
import type {
  AppSettings,
  ProviderFamilyDomain,
  ProviderFamilyConnectionSelection,
} from "@spark/shared";

/** Shared by the settings page and the Composer: submit the identity first, then the existing Provider sync publishes the executable catalog. */
export async function persistProviderFamilyConnection<T>({
  family,
  selection,
  read,
  update,
  synchronize,
}: {
  family: ProviderFamilyDomain;
  selection: ProviderFamilyConnectionSelection;
  read: () => Promise<Partial<AppSettings>>;
  update: ISettingService["update"];
  synchronize: (restoring?: boolean) => Promise<T>;
}): Promise<T> {
  const before = { ...(await read()) };
  const updatedAt = Math.max(Date.now(), (before.providerFamilyDomainUpdatedAt ?? 0) + 1);
  // Reason: the full mapping read across windows can go stale; the submit must be compared by the settings owner inside the write lock, and a conflict goes back to the user for a retry.
  await update(
    {
      providerFamilyDomain: family,
      providerFamilyDomainUpdatedAt: updatedAt,
      providerFamilyDomainMigrated: true,
      providerFamilyConnectionSelections: {
        ...before.providerFamilyConnectionSelections,
        [family]: selection,
      },
    },
    {
      providerFamilyDomain: before.providerFamilyDomain,
      providerFamilyConnectionSelections: before.providerFamilyConnectionSelections,
      providerFamilyDomainUpdatedAt: before.providerFamilyDomainUpdatedAt ?? 0,
    },
  );
  try {
    return await synchronize();
  } catch (cause) {
    // Reason: when the settings saved but the sync failed, the old model may use the new team identity; restore the settings and re-sync — do not merely roll back the checkmark.
    try {
      const latest = await read();
      // Reason: connections are saved per brand while the global brand is shared across windows; comparing only the connection value would roll back another brand's new selection.
      if (
        latest.providerFamilyDomain === family &&
        latest.providerFamilyDomainUpdatedAt === updatedAt &&
        JSON.stringify(latest.providerFamilyConnectionSelections?.[family]) ===
          JSON.stringify(selection)
      ) {
        // Reason: a concurrent operation may still land between the ownership check above and the write; the rollback must also CAS inside the lock.
        await update(
          {
            providerFamilyDomain: before.providerFamilyDomain,
            providerFamilyDomainUpdatedAt: Date.now(),
            providerFamilyConnectionSelections: {
              ...latest.providerFamilyConnectionSelections,
              [family]: before.providerFamilyConnectionSelections?.[family],
            },
          },
          {
            providerFamilyDomain: latest.providerFamilyDomain,
            providerFamilyConnectionSelections: latest.providerFamilyConnectionSelections,
            providerFamilyDomainUpdatedAt: latest.providerFamilyDomainUpdatedAt ?? 0,
          },
        );
        await synchronize(true);
      }
    } catch (rollbackError) {
      // A CAS conflict means the other operation succeeded; keep the new settings, report the original sync failure, and do not republish the restored catalog.
      if (
        rollbackError instanceof Error &&
        rollbackError.message === "Account connection settings changed"
      )
        throw cause;
      throw new AggregateError(
        [cause, rollbackError],
        "Connection synchronization and restoration failed",
      );
    }
    throw cause;
  }
}

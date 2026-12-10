import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * Credential management service
 *
 * Provides key-value credential reads and writes.
 * The implementing side (host process) is responsible for the details of encrypted storage,
 * and the consuming side (renderer) calls only through RPC and does not specify the storage location; after a confirmed recovery a backup receipt can be shown.
 */
export interface ICredentialService {
  /** Read-only detection of the whole container; ordinary IO errors or a single-field decryption failure are not treated as corruption. */
  inspectStore(): Promise<{ status: "healthy" } | { status: "corrupt"; fingerprint: string }>;
  /** After the user's explicit confirmation, submit the corruption fingerprint; back up, verify and rebuild inside the original lock, and an old fingerprint only returns changed. */
  recoverStore(
    fingerprint: string,
  ): Promise<{ status: "changed" } | { status: "recovered"; backupPath: string }>;
  load(key: string): Promise<string | null>;
  save(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** Cafe mode: returns only the key names of credentials (never the values). Available only on local desktop, not offered by remote/phone entries. */
  listKeyNames?(): Promise<string[]>;
  /** Cafe mode: deletes multiple keys at once, returning the actual number deleted. Available only on local desktop. */
  deleteKeys?(keys: string[]): Promise<number>;
}

export const ICredentialService = createServiceDescriptor<ICredentialService>(
  ServiceChannels.Credential,
);

export function scopeCredentialServiceForRpc(
  service: ICredentialService,
  localDesktopRecovery: boolean,
): ICredentialService {
  if (localDesktopRecovery) return service;
  const rejectRecovery = async (): Promise<never> => {
    throw Object.assign(
      new Error("Credential store recovery is only available from local Desktop"),
      {
        kind: "feature_disabled" as const,
      },
    );
  };
  // Neither clientMode nor a self-claimable host ticket is recovery authorization. All RPCs are read/write-only by default,
  // and the only local Desktop MessagePort publish point explicitly allows it, to avoid a new network entry missing the restriction.
  return {
    load: service.load.bind(service),
    save: service.save.bind(service),
    delete: service.delete.bind(service),
    inspectStore: rejectRecovery,
    recoverStore: rejectRecovery,
  };
}

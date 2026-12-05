export interface EnsureSourceServerBoundaryAcknowledgedOptions<TVersion extends number> {
  currentVersion?: TVersion;
  targetVersion: TVersion;
  requestAcknowledgement: () => Promise<boolean>;
  persistVersion: (version: TVersion) => Promise<void>;
  isCurrent?: () => boolean;
}

/**
 * Phase one's capability boundary is a required acknowledgement: the version is persisted only after the user explicitly confirms.
 * A cancel, a concurrent-confirmation conflict or a component unmount must never be disguised as already-read.
 */
export async function ensureSourceServerBoundaryAcknowledged<TVersion extends number>(
  options: EnsureSourceServerBoundaryAcknowledgedOptions<TVersion>,
): Promise<boolean> {
  if (options.isCurrent?.() === false || options.currentVersion === options.targetVersion)
    return false;
  if (!(await options.requestAcknowledgement())) return false;
  // After the connect/form is canceled, a late confirmation must not consume the first introduction on behalf of the invalidated intent.
  if (options.isCurrent?.() === false) return false;
  await options.persistVersion(options.targetVersion);
  return true;
}

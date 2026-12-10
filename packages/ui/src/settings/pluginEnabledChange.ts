interface SuccessfulPluginEnabledChangeOptions {
  submit: () => Promise<boolean>;
  isCurrent: () => boolean;
  onSuccess: () => void | Promise<void>;
}

/**
 * Only after the server has confirmed this plugin enable/disable succeeded may the authorization guide or runtime refresh continue.
 *
 * The old flow opened the authorization dialog before the RPC to enable CUA completed; when the RPC failed or the response came late after a page switch,
 * the user would still see an expired dialog that could continue authorizing, causing a split state of "plugin not enabled but authorized".
 */
export async function runAfterSuccessfulPluginEnabledChange({
  submit,
  isCurrent,
  onSuccess,
}: SuccessfulPluginEnabledChangeOptions): Promise<boolean> {
  const succeeded = await submit();
  if (!succeeded || !isCurrent()) {
    return false;
  }

  await onSuccess();
  return true;
}

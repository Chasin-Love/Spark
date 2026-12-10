export interface RemoteServerBundleValidationInput {
  bundledInputs: string[];
  source: string;
}

// keyring loads native modules per target platform; esbuild must not expand it into .node files for every platform.
export const REMOTE_SERVER_NATIVE_EXTERNALS = ["@napi-rs/keyring"];

const unresolvedUndiciRuntimeImportPattern = /\b(?:require|import)\d*\(["']undici["']\)/;

export function validateRemoteServerBundle({ source }: RemoteServerBundleValidationInput): void {
  const hasUnresolvedUndiciRuntimeImport = unresolvedUndiciRuntimeImportPattern.test(source);

  if (hasUnresolvedUndiciRuntimeImport) {
    // remote deploy uploads only the single forge-server.cjs to ~/.spark/server/.
    // only a leftover bare undici runtime import in the bundle means the remote still depends on node_modules;
    // if the code no longer uses undici, "no dependency" must not be misread as "not inlined".
    throw new Error(
      'Remote server bundle must inline undici. Found unresolved runtime dependency "undici".',
    );
  }
}

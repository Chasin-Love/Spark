// E2E extension fixture (docs/plugins/extension-host.md section 17.7, P3b): a coded extension installed from the plugin store.
// Writes one log line on activation; when another extension already holds the session permission, it should activate only after user confirmation.
export function activate(ctx) {
  ctx.log.info("E2E_STORE_ACTIVATED plugin=" + ctx.extension.id);
}

export function deactivate() {}

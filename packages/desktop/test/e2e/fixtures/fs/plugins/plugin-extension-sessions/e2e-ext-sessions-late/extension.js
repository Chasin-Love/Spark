// E2E extension fixture (docs/plugins/extension-host.md section 17.7 "enable confirmation"): a coded extension, initially disabled.
// After being enabled, writes one line on activation, proving the extension really ran after the enable confirmation.
export function activate(ctx) {
  ctx.log.info("E2E_SESSIONS_LATE_ACTIVATED plugin=e2e-ext-sessions-late@inline");
}

export function deactivate() {}

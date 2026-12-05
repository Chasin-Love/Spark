// E2E extension fixture (PLM-EXT-P2E): a second extension that writes one line on activation, used to verify per-plugin filtering.
export function activate(ctx) {
  ctx.log.info("E2E_LOGS_PEER_INFO");
}

export function deactivate() {}

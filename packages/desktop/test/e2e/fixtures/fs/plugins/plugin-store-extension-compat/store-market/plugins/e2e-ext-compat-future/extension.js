// PLM-EXT-STORE fixture: only logs one activation line.
export function activate(ctx) {
  ctx.log.info("E2E_EXT_COMPAT_ACTIVATED plugin=" + ctx.extension.id);
}

// E2E extension fixture: a hardcoded infinite loop in the command jams the extension process's event loop, for liveness-probe and crash-budget acceptance.
export function activate(ctx) {
  ctx.commands.register("hang", () => {
    ctx.log.warn("E2E_EXT_HANG_START");
    for (;;) {
      // Deliberately not returned.
    }
  });
  ctx.slots.update("hang", { text: "E2E hang", tooltip: "E2E_EXT_HANG_TOOLTIP" });
}

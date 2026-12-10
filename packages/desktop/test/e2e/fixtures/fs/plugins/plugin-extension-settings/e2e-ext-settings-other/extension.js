// E2E extension fixture (docs/plugins/extension-host.md sections 16.7, 18.1 H1): a second extension, verifying settings.get only gives
// the caller's own plugin, and settings.update can only write keys in its own userConfig.
// On env.onDidChange (current value first after subscribing), reads its own settings and logs one line; only key names and hasToken are recorded, not values.
// On the first env received, tries two writes (both should report invalid-input): the key token that does not belong to it, and mode with a mismatched type.
export function activate(ctx) {
  let triedUpdates = false;
  const tryUpdate = (name, update) =>
    ctx.settings.update(update).then(
      () => ctx.log.info(`E2E_SETTINGS_FOREIGN ${name} ok`),
      (error) => ctx.log.info(`E2E_SETTINGS_FOREIGN ${name} code=${error?.code ?? "unknown"}`),
    );
  ctx.env.onDidChange(({ locale }) => {
    ctx.settings
      .get()
      .then(({ values }) => {
        const keys = Object.keys(values).sort().join(",");
        ctx.log.info(
          `E2E_SETTINGS_PROBE plugin=e2e-ext-settings-other locale=${locale} hasToken=${"token" in values} mode=${String(values.mode ?? "")} keys=${keys}`,
        );
      })
      .catch((error) => ctx.log.error(`E2E_SETTINGS_PROBE failed: ${error?.code ?? error}`));
    if (triedUpdates) return;
    triedUpdates = true;
    void tryUpdate("token", { values: { token: "E2E-FORGED" } }).then(() =>
      tryUpdate("mode-type", { values: { mode: 1 } }),
    );
  });
}

export function deactivate() {}

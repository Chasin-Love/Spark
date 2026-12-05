/**
 * E2E operations for the settings page Scope menu.
 *
 * The first level lists only the "User" and "Projects" entries per device, with projects inside each device's "Projects" submenu
 * (docs/issues/data-sync/19-scope-menu-project-submenu.md). Cases pick options by stable scope key,
 * never inferring membership from display text or position.
 */

const PROJECTS_TRIGGER = '[data-scope-projects-trigger="true"]';

/**
 * Pick a key in the already-open Scope menu. When the option is not on the first level, each round opens the next device's "Projects"
 * submenu and looks again; submenu content renders on the frame after opening, so advance by polling.
 */
export async function clickOpenScopeMenuOption(
  key: string,
  options: { timeout?: number; timeoutMsg?: string } = {},
): Promise<void> {
  let attempt = 0;
  await browser.waitUntil(
    () =>
      browser.execute(
        (expected, index, projectsTrigger) => {
          const option = Array.from(
            document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
          ).find((item) => item.dataset.pluginScopeKey === expected);
          if (option) {
            option.click();
            return true;
          }
          const triggers = Array.from(document.querySelectorAll<HTMLElement>(projectsTrigger));
          triggers[index % Math.max(triggers.length, 1)]?.click();
          return false;
        },
        key,
        attempt++,
        PROJECTS_TRIGGER,
      ),
    {
      timeout: options.timeout ?? 15_000,
      timeoutMsg: options.timeoutMsg ?? `Scope 菜单没有出现 ${key}`,
    },
  );
}

/**
 * In the already-open menu, open one device's "Projects" submenu ("local" for the local machine, the device id for a remote).
 * The submenu closes as soon as it loses focus; only one device's projects are visible at a time.
 */
export async function openScopeProjectSubmenu(device: string): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(
        (projectsTrigger, expectedDevice) => {
          const trigger = Array.from(document.querySelectorAll<HTMLElement>(projectsTrigger)).find(
            (item) => item.dataset.scopeDevice === expectedDevice,
          );
          if (!trigger) return false;
          if (trigger.dataset.state !== "open") trigger.click();
          return trigger.dataset.state === "open";
        },
        PROJECTS_TRIGGER,
        device,
      ),
    { timeout: 15_000, timeoutMsg: `Scope 菜单没有打开「${device}」的项目子菜单` },
  );
}

/** Read all options of the open menu: the first level's "User" plus the projects inside each device's "Projects" submenu. */
export async function readOpenScopeMenuOptions(): Promise<Array<{ key: string; text: string }>> {
  const collect = () =>
    browser.execute(() =>
      Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')).map((item) => ({
        key: item.dataset.pluginScopeKey ?? "",
        text: item.innerText.trim(),
      })),
    );
  const options = new Map<string, { key: string; text: string }>();
  for (const option of await collect()) options.set(option.key, option);
  const devices = await browser.execute(
    (projectsTrigger) =>
      Array.from(document.querySelectorAll<HTMLElement>(projectsTrigger)).map(
        (trigger) => trigger.dataset.scopeDevice ?? "",
      ),
    PROJECTS_TRIGGER,
  );
  for (const device of devices) {
    await openScopeProjectSubmenu(device);
    for (const option of await collect()) options.set(option.key, option);
  }
  return [...options.values()];
}

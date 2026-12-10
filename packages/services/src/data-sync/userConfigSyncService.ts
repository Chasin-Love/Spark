import type { UserConfigSyncCategory, UserConfigSyncPayloadMap } from "@spark/shared";
import { createCommandDataSyncMethods } from "./commandDataSync.js";
import type { IDataSyncCategoryService, IUserConfigSyncService } from "./contract.js";
import { createHookDataSyncMethods } from "./hookDataSync.js";
import { createSubagentDataSyncMethods } from "./subagentDataSync.js";

type CategoryMethods = {
  [C in UserConfigSyncCategory]: IDataSyncCategoryService<UserConfigSyncPayloadMap[C]>;
};

/**
 * User config sync channel: dispatches by category to each category's implementation (add one entry to categories for a new category).
 * category comes from RPC and is validated at runtime; an unknown value errors out directly, with no fallback to any category.
 */
export function createUserConfigSyncService(): IUserConfigSyncService {
  const categories: CategoryMethods = {
    subagents: createSubagentDataSyncMethods(),
    commands: createCommandDataSyncMethods(),
    hooks: createHookDataSyncMethods(),
  };

  function resolve<C extends UserConfigSyncCategory>(category: C): CategoryMethods[C] {
    if (!Object.hasOwn(categories, category)) {
      throw new Error(`unknown user config sync category: ${String(category)}`);
    }
    return categories[category];
  }

  return {
    listSyncItems: async ({ category }) => await resolve(category).listSyncItems(),
    getSyncContentHashes: async ({ category, keys }) =>
      await resolve(category).getSyncContentHashes({ keys }),
    checkSyncWriteAccess: async ({ category }) => await resolve(category).checkSyncWriteAccess(),
    exportSyncItems: async ({ category, keys }) =>
      await resolve(category).exportSyncItems({ keys }),
    importSyncItems: async ({ category, payload, items }) =>
      await resolve(category).importSyncItems({ payload, items }),
  };
}

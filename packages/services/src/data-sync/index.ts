// Browser-safe public entry: exports only the contract. The Renderer reaches here via @spark/services and must not pull in implementations such as node:fs.
export type { IDataSyncCategoryService } from "./contract.js";
export { IDeviceSyncStateService, IUserConfigSyncService } from "./contract.js";

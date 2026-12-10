import type { SkillDataSyncPayload } from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";
import type { IDataSyncCategoryService } from "../data-sync/contract.js";

/** Skill sync service: the data sync dialog uses the unified shape of IDataSyncCategoryService. */
export type ISkillSyncService = IDataSyncCategoryService<SkillDataSyncPayload>;

export const ISkillSyncService = createServiceDescriptor<ISkillSyncService>(
  ServiceChannels.SkillSync,
);

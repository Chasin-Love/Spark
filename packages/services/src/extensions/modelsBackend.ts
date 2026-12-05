import { ExtensionError, type ExtensionModel } from "@spark/shared/extension-host";
import type { IModelSelectionService } from "#src/model-provider/providerFacadeServices.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";

// The backend of the models.list capability (docs/plugins/extension-host.md section 18.1 H9, (1) call an existing service):
// read the same view as the input box model picker (IModelSelectionService.getView), where hidden providers have already been filtered by it.

export interface ModelsBackendDeps {
  /** The Window Host's model selection service; without it models.list reports unavailable. */
  modelSelection: Pick<IModelSelectionService, "getView"> | undefined;
  logger: Pick<ServiceLogger, "debug">;
}

export interface ModelsBackend {
  list(): Promise<ExtensionModel[]>;
}

export function createModelsBackend(deps: ModelsBackendDeps): ModelsBackend {
  return {
    async list() {
      if (!deps.modelSelection) {
        throw new ExtensionError("unavailable", "model selection is unavailable");
      }
      const view = await deps.modelSelection.getView();
      // Same as the picker: a provider's display name defaults to providerId, and the model label is the modelId.
      const models = view.providers.flatMap((provider) =>
        provider.models.map((model) => ({
          id: `${provider.providerId}/${model.modelId}`,
          providerId: provider.providerId,
          modelId: model.modelId,
          label: model.modelId,
          providerName: provider.providerName?.trim() || provider.providerId,
        })),
      );
      deps.logger.debug(undefined, `models.list returned ${models.length} models`);
      return models;
    },
  };
}

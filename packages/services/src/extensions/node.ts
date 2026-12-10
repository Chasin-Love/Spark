// The Window Host side implementation entry, re-exported by @spark/services/node.
export {
  createWindowHostExtensions,
  type WindowHostExtensions,
  type WindowHostExtensionsDeps,
} from "#src/extensions/windowHostExtensions.js";
export {
  createCapabilityHandlers,
  createCapabilityGateway,
  type CapabilityBackends,
  type CapabilityCallContext,
  type CapabilityHandler,
  type CapabilityHandlerMap,
} from "#src/extensions/capabilityGateway.js";

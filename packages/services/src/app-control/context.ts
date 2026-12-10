import { SessionControlError, type AppTrustedContext } from "@spark/session-control/contracts";
import type {
  AppControlBinding,
  AppControlClientBinding,
  AppControlDiscoveryBatch,
} from "#src/app-control/contract.js";

export const appControlBindingKey = Symbol("app-control-binding");
/** Connection facts of a session class (model tool) or client class (section 17.2), plus the discovery source captured by this call. */
export type BoundAppBinding = (AppControlBinding | AppControlClientBinding) & {
  discovery?: AppControlDiscoveryBatch;
};
export type BoundAppContext = AppTrustedContext & { [appControlBindingKey]?: BoundAppBinding };
export function getAppControlBinding(context: AppTrustedContext): BoundAppBinding {
  const binding = (context as BoundAppContext)[appControlBindingKey];
  if (!binding) throw new SessionControlError("forbidden", "Missing trusted App binding");
  binding.assertCurrent();
  if (context.signal?.aborted || binding.signal.aborted)
    throw new SessionControlError("cancelled", "App control call cancelled");
  return binding;
}

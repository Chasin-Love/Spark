import { useServices } from "./useServices.js";

/**
 * Onboarding completion record service (persisted locally, uploaded to the server later).
 * Returns null when an old test double / an unsupported host has not registered this service, and the caller must null-check and degrade.
 * Pure rendering tests with no ServiceProvider (where the service is irrelevant to the behavior under test) also get null instead of an error:
 * useContext is called inside a try and runs on every render, so the hook call order stays stable.
 */
export function useOnboardingRecordService() {
  try {
    const services = useServices();
    return services.onboardingRecordService ?? null;
  } catch {
    return null;
  }
}

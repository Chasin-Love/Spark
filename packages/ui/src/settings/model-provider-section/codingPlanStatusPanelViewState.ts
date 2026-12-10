import type { CodingPlanStatus } from "./constants.js";

export interface CodingPlanStatusPanelViewState {
  displayStatus: CodingPlanStatus;
  actionStatus: CodingPlanStatus;
  balanceStatus: CodingPlanStatus;
  loginLoading: boolean;
}

export function resolveCodingPlanStatusPanelViewState({
  status,
  loginPending,
}: {
  status: CodingPlanStatus;
  loginPending: boolean;
}): CodingPlanStatusPanelViewState {
  if (!loginPending) {
    return buildStableCodingPlanStatusPanelViewState(status, false);
  }

  if (status === "purchased" || status === "notPurchased") {
    // Both of these states come from the resolved entitlement snapshot. During a background refresh keep showing
    // the cached result and keep only the loading flag, to avoid the detail flickering between old data and checking.
    return buildStableCodingPlanStatusPanelViewState(status, true);
  }

  return {
    // Login pending and entitlement query checking are two different semantics.
    // The login-in-progress status text needs to give checking feedback, but the button must still be kept per the pre-click state and show a spinner;
    // the Start Plan balance card also must not appear early because of login pending.
    displayStatus: "checking",
    actionStatus: status,
    balanceStatus: status,
    loginLoading: true,
  };
}

function buildStableCodingPlanStatusPanelViewState(
  status: CodingPlanStatus,
  loginLoading: boolean,
): CodingPlanStatusPanelViewState {
  return {
    displayStatus: status,
    actionStatus: status,
    balanceStatus: status,
    loginLoading,
  };
}

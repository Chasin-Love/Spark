import type {
  SparkAutomationIntervalUnit,
  SparkAutomationScheduleRule,
  SparkAutomationUpdateParams,
} from "@spark/shared";

/** Controlled cap of the session-side custom repeat carrier; do not tighten the domain cap of the manage page's history scheduleRule. */
const MAX_SESSION_AUTOMATION_INTERVAL = 200;

/** Session-side custom repeat carrier pairing, range, or mutual-exclusion validation failed. */
export class InvalidAutomationIntervalCarrierError extends Error {
  constructor(message: string) {
    super(`Invalid custom repeat input: ${message}`);
    this.name = "InvalidAutomationIntervalCarrierError";
  }
}

/**
 * Validate the interval carrier shared by the session Cron tool and the UI.
 *
 * intervalUnit + interval are controlled input; the service layer must re-validate, so legacy clients or internal calls cannot bypass
 * contract/protocol and write intervals beyond UI semantics. `scheduleRule: null` is update's explicit-clear
 * semantics and cannot be mixed with a carrier, otherwise new-rule and clear-rule are indistinguishable.
 */
export function assertValidAutomationIntervalCarrier(input: {
  intervalUnit?: SparkAutomationIntervalUnit;
  interval?: number;
  scheduleRule?: SparkAutomationScheduleRule | null;
  relativeDelayMinutes?: number;
  recurring?: boolean;
  maxRuns?: number | null;
}): void {
  const { intervalUnit, interval, scheduleRule, relativeDelayMinutes, recurring, maxRuns } = input;
  if ((intervalUnit === undefined) !== (interval === undefined)) {
    throw new InvalidAutomationIntervalCarrierError(
      "intervalUnit and interval must be submitted together or both omitted",
    );
  }
  if (
    interval !== undefined &&
    (!Number.isInteger(interval) || interval < 1 || interval > MAX_SESSION_AUTOMATION_INTERVAL)
  ) {
    throw new InvalidAutomationIntervalCarrierError("interval must be an integer from 1 to 200");
  }
  if (intervalUnit !== undefined && relativeDelayMinutes !== undefined) {
    throw new InvalidAutomationIntervalCarrierError(
      "intervalUnit is a recurring carrier and cannot be submitted with the one-time relativeDelayMinutes",
    );
  }
  if (intervalUnit !== undefined && scheduleRule !== undefined) {
    throw new InvalidAutomationIntervalCarrierError(
      "The intervalUnit carrier cannot be submitted together with a direct scheduleRule",
    );
  }
  // The carrier's true semantics is infinite loop; if recurring=false or maxRuns were allowed through, the repository would
  // end it as a one-shot / bounded task after the first dispatch, leaving scheduleRule and the lifecycle mode contradicting each other.
  if (intervalUnit !== undefined && recurring === false) {
    throw new InvalidAutomationIntervalCarrierError("The intervalUnit carrier must use recurring=true");
  }
  if (intervalUnit !== undefined && typeof maxRuns === "number") {
    throw new InvalidAutomationIntervalCarrierError(
      "The intervalUnit carrier cannot be submitted with a finite maxRuns",
    );
  }
}

/** A carrier update must atomically switch the infinite loop, so scheduleRule and the lifecycle mode never detach. */
export function forceIntervalCarrierRecurring(
  params: SparkAutomationUpdateParams,
): SparkAutomationUpdateParams {
  return { ...params, recurring: true, maxRuns: null };
}

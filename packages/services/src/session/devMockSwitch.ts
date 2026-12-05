// Spark: the off-peak mock gateway is test code. It only turns on when BOTH variables are set,
// so a stray SPARK_OFFPEAK_MOCK=1 in a normal run does nothing.
export function isOffPeakMockRequested(env: NodeJS.ProcessEnv = process.env): boolean {
  return env["SPARK_OFFPEAK_MOCK"] === "1" && env["SPARK_ALLOW_DEV_MOCKS"] === "1";
}

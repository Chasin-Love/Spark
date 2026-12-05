import { describe, expect, it } from "vitest";
import { shouldRecordModelIO } from "../src/model/runner-debug.js";

// Spark item 22: model-IO recording is OFF unless SPARK_RECORD_MODEL_IO=1.
describe("shouldRecordModelIO", () => {
  it("is off by default in every run kind", () => {
    for (const env of [{}, { SPARK_RUNTIME_ENV: "development" }, { SPARK_RUNTIME_ENV: "production" }])
      expect(shouldRecordModelIO(env)).toBe(false);
  });
  it("only the exact value 1 turns it on", () => {
    for (const v of ["0", "true", "yes", "", " 1"])
      expect(shouldRecordModelIO({ SPARK_RUNTIME_ENV: "production", SPARK_RECORD_MODEL_IO: v })).toBe(false);
    expect(shouldRecordModelIO({ SPARK_RUNTIME_ENV: "production", SPARK_RECORD_MODEL_IO: "1" })).toBe(true);
    expect(shouldRecordModelIO({ SPARK_RUNTIME_ENV: "development", SPARK_RECORD_MODEL_IO: "1" })).toBe(true);
  });
  it("tests never write, even with the switch on", () => {
    expect(shouldRecordModelIO({ SPARK_RUNTIME_ENV: "test", SPARK_RECORD_MODEL_IO: "1" })).toBe(false);
  });
});

// Spark item 24: the Settings toggle flips the same single choke point.
describe("shouldRecordModelIO with the Settings toggle", () => {
  it("setting true turns it on, false or missing leaves it off", () => {
    const env = { SPARK_RUNTIME_ENV: "production" };
    expect(shouldRecordModelIO(env, true)).toBe(true);
    expect(shouldRecordModelIO(env, false)).toBe(false);
    expect(shouldRecordModelIO(env)).toBe(false);
  });
  it("env switch still works with the setting off", () => {
    expect(shouldRecordModelIO({ SPARK_RUNTIME_ENV: "production", SPARK_RECORD_MODEL_IO: "1" }, false)).toBe(true);
  });
  it("tests never write even with the setting on", () => {
    expect(shouldRecordModelIO({ SPARK_RUNTIME_ENV: "test" }, true)).toBe(false);
  });
});

import { expectTypeOf, it } from "vitest";
import type { ModelRequestSessionFeature } from "@spark/contracts";
import type { AgentRuntimeInternal } from "../../src/runtime/internal.js";
import {
  readSessionFeatures,
  recordSessionFeature,
  recordSessionFeatureFromToolSearchExposure,
  sessionFeatureFromToolSearchExposure,
  sessionFeaturesFromToolResult,
} from "../../src/runtime/session-features/contract.js";

// For behavior and failure paths see session-features.test.ts; this contract pins the tagging entry point and the shape of the read snapshot.
it("打点入口绑定 runtime this，读取返回只读的标签数组", () => {
  expectTypeOf(recordSessionFeature).thisParameter.toEqualTypeOf<AgentRuntimeInternal>();
  expectTypeOf(recordSessionFeature).returns.toEqualTypeOf<boolean>();
  expectTypeOf(
    recordSessionFeatureFromToolSearchExposure,
  ).thisParameter.toEqualTypeOf<AgentRuntimeInternal>();
  expectTypeOf(readSessionFeatures).returns.toEqualTypeOf<readonly ModelRequestSessionFeature[]>();
  expectTypeOf(sessionFeaturesFromToolResult).returns.toEqualTypeOf<ModelRequestSessionFeature[]>();
  expectTypeOf(sessionFeatureFromToolSearchExposure).returns.toEqualTypeOf<
    ModelRequestSessionFeature | undefined
  >();
});

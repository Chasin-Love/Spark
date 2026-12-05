// Injected by each bundler through define, to avoid cross-bundler compatibility problems of runtime JSON import.
// In a non-build environment (such as the mocha of e2e tests) define does not exist,
// so a typeof check + fallback avoids ReferenceError.
declare const __SPARK_VERSION__: string;
declare const __SPARK_COMMIT__: string;
declare const __SPARK_BUILD_TIME__: string;

export const SPARK_VERSION: string =
  typeof __SPARK_VERSION__ !== "undefined" ? __SPARK_VERSION__ : "0.0.0-dev";
export const SPARK_COMMIT: string =
  typeof __SPARK_COMMIT__ !== "undefined" ? __SPARK_COMMIT__ : "unknown";
export const SPARK_BUILD_TIME: string =
  typeof __SPARK_BUILD_TIME__ !== "undefined" ? __SPARK_BUILD_TIME__ : "unknown";

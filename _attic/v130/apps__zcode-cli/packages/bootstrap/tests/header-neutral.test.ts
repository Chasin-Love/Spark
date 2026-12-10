import { describe, expect, it } from "vitest";
import { createRuntimeAiSdkModelExecutionConfig } from "../src/model-config.js";

describe("model request headers are neutral by default", () => {
  it("sends no product, platform or timezone headers to any model server", () => {
    expect(createRuntimeAiSdkModelExecutionConfig({ SPARK_APP_VERSION: "1.0.0" }, {}).defaultHeaders).toEqual({});
  });
  it("sends them only when SPARK_SEND_ATTRIBUTION_HEADERS=1 is set on purpose", () => {
    const h = createRuntimeAiSdkModelExecutionConfig({ SPARK_SEND_ATTRIBUTION_HEADERS: "1" }, {}).defaultHeaders as Record<string, string>;
    expect(h["X-Client-Timezone"]).toBeTruthy();
  });
});

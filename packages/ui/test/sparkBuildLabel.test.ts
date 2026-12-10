import { describe, expect, it } from "vitest";
import { SPARK_BUILD_LABEL, SPARK_DELIVERY_DATE, SPARK_DELIVERY_ID } from "../src/lib/sparkBuildLabel";

// v134: the label still said "B7c v71" while v133 was installed. It must carry the current delivery id.
describe("build label", () => {
  it("names the delivery id and date, and is not an old build", () => {
    expect(SPARK_BUILD_LABEL).toBe(`Spark native build (${SPARK_DELIVERY_DATE}, B7c ${SPARK_DELIVERY_ID})`);
    expect(SPARK_BUILD_LABEL).not.toContain("v71");
    expect(Number(/^v(\d+)$/.exec(SPARK_DELIVERY_ID)?.[1])).toBeGreaterThanOrEqual(134);
  });
});

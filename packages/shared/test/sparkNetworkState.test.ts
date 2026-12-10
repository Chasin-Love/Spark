import { describe, expect, it } from "vitest";
import { describeNetworkState, formatNetworkState } from "../src/sparkNetworkState.js";

const find = (lines: ReturnType<typeof describeNetworkState>, part: string) =>
  lines.find((l) => l.name.includes(part))!;

describe("network state text (v135)", () => {
  it("default: every outbound switch is off and the text says so", () => {
    const lines = describeNetworkState({ env: {} });
    expect(lines.every((l) => !l.on)).toBe(true);
    const text = formatNetworkState({ env: {}, now: new Date("2026-12-06T10:00:00Z") });
    expect(text).toContain("All outbound switches are off");
    expect(text).not.toContain("WARNING");
    expect(text).toContain("2026-12-06T10:00:00.000Z");
  });
  it("each switch shows ON only for the exact value 1", () => {
    expect(find(describeNetworkState({ env: { SPARK_ALLOW_VENDOR_ENDPOINTS: "1" } }), "vendor").on).toBe(true);
    expect(find(describeNetworkState({ env: { SPARK_ALLOW_VENDOR_ENDPOINTS: "true" } }), "vendor").on).toBe(false);
    expect(find(describeNetworkState({ env: { SPARK_ALLOW_GENUI_CDN: "1" } }), "generated pages").on).toBe(true);
    expect(find(describeNetworkState({ env: { SPARK_ALLOW_GENUI_CDN: "yes" } }), "generated pages").on).toBe(false);
  });
  it("telemetry is ON only with the switch AND a build endpoint", () => {
    const sw = { SPARK_TELEMETRY_ENABLED: "1" };
    expect(find(describeNetworkState({ env: sw, telemetryEndpointInjected: true }), "usage telemetry").on).toBe(true);
    const noEndpoint = find(describeNetworkState({ env: sw, telemetryEndpointInjected: false }), "usage telemetry");
    expect(noEndpoint.on).toBe(false);
    expect(noEndpoint.note).toContain("no endpoint");
    expect(find(describeNetworkState({ env: {}, telemetryEndpointInjected: true }), "usage telemetry").on).toBe(false);
  });
  it("an OTLP endpoint in the environment is reported", () => {
    expect(find(describeNetworkState({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: "https://x.example" } }), "OTLP").on).toBe(true);
    expect(find(describeNetworkState({ env: { OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "https://x.example" } }), "OTLP").on).toBe(true);
  });
  it("any ON switch puts a WARNING line in the text", () => {
    expect(formatNetworkState({ env: { SPARK_ALLOW_VENDOR_ENDPOINTS: "1" } })).toContain("WARNING");
  });
  it("auto update and crash upload are always reported off", () => {
    const lines = describeNetworkState({ env: { SPARK_ALLOW_VENDOR_ENDPOINTS: "1", SPARK_TELEMETRY_ENABLED: "1" } });
    expect(find(lines, "auto update").on).toBe(false);
    expect(find(lines, "crash report").on).toBe(false);
  });
});

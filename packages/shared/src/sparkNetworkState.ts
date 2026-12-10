/**
 * v135: one place that says, in plain words, which outbound-network switches are on in this run.
 * Pure function (no fs), so the renderer bundle can import it too. The desktop main process writes the result to
 * <app config dir>/network-state.txt at start-up and logs it, so nothing goes out without it being written down.
 */
export interface NetworkStateInput {
  env: Record<string, string | undefined> | undefined;
  /** True when a build-time ARMS/report endpoint was injected into this build. */
  telemetryEndpointInjected?: boolean;
  now?: Date;
}

function on(env: Record<string, string | undefined> | undefined, key: string): boolean {
  return env?.[key]?.trim() === "1";
}

function set(env: Record<string, string | undefined> | undefined, key: string): boolean {
  return Boolean(env?.[key]?.trim());
}

export interface NetworkStateLine {
  name: string;
  on: boolean;
  note: string;
}

export function describeNetworkState(input: NetworkStateInput): NetworkStateLine[] {
  const env = input.env;
  const telemetrySwitch = on(env, "SPARK_TELEMETRY_ENABLED");
  const otlp = set(env, "OTEL_EXPORTER_OTLP_ENDPOINT") || set(env, "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT");
  return [
    {
      name: "vendor servers (Z.ai, BigModel, codegeex)",
      on: on(env, "SPARK_ALLOW_VENDOR_ENDPOINTS"),
      note: "SPARK_ALLOW_VENDOR_ENDPOINTS=1 turns on sign-in, vendor CDN, share, relay, marketing. Default off.",
    },
    {
      name: "usage telemetry (ARMS / report)",
      on: telemetrySwitch && input.telemetryEndpointInjected === true,
      note: telemetrySwitch
        ? input.telemetryEndpointInjected === true
          ? "switch is on and this build has an endpoint: reports can be sent"
          : "switch is on but this build has no endpoint: nothing can be sent"
        : "SPARK_TELEMETRY_ENABLED=1 is not set. Default off.",
    },
    {
      name: "OTLP model telemetry",
      on: otlp,
      note: otlp ? "an OTEL_EXPORTER_OTLP endpoint is set in the environment" : "no OTEL_EXPORTER_OTLP endpoint is set",
    },
    {
      name: "generated pages loading public CDNs and fonts",
      on: on(env, "SPARK_ALLOW_GENUI_CDN"),
      note: "SPARK_ALLOW_GENUI_CDN=1 lets generated pages load scripts and fonts from the internet. Default off.",
    },
    { name: "auto update", on: false, note: "hard off in this build" },
    { name: "crash report upload", on: false, note: "dumps stay on this computer (local-only address)" },
  ];
}

export function formatNetworkState(input: NetworkStateInput): string {
  const lines = describeNetworkState(input);
  const stamp = (input.now ?? new Date()).toISOString();
  const body = lines.map((l) => `${l.on ? "ON " : "off"}  ${l.name}: ${l.note}`);
  const anyOn = lines.some((l) => l.on);
  return [
    "Spark network state (written at start-up)",
    `Time: ${stamp}`,
    anyOn ? "WARNING: at least one switch is ON." : "All outbound switches are off. Model calls go only to the provider you configured.",
    "",
    ...body,
    "",
  ].join("\n");
}

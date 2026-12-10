import { parseArgs } from "node:util";

const groups = {
  "session-ready-only": ["session-ready"],
  "background-only": ["background"],
  "photocraft-background-only": ["background"],
  "showcase-only": ["showcase"],
  "sampling-only": ["sampling"],
  "rows-only": ["rows"],
  "managed-only": ["interaction", "managed", "managed-empty"],
  "chain-only": ["chain"],
  "retention-only": ["retention"],
  "storage-only": ["write", "read", "empty"],
};

export function parseMcpAppsHostOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      ...Object.fromEntries(Object.keys(groups).map((key) => [key, { type: "boolean" }])),
      "reuse-agent-build": { type: "boolean" },
      "output-dir": { type: "string" },
    },
  });
  const selected = Object.keys(groups).filter((key) => values[key]);
  // The formal entry must not silently run another scenario because of a mistyped argument or mixed modes.
  if (selected.length > 1) throw new Error("Select only one MCP App E2E group");
  if (values["output-dir"] !== undefined && !values["output-dir"].trim())
    throw new Error("output-dir must not be empty");
  return {
    modes: selected.length
      ? groups[selected[0]]
      : [
          "write",
          "read",
          "empty",
          "chain",
          "interaction",
          "managed",
          "managed-empty",
          "retention",
          "rows",
          "sampling",
          "background",
        ],
    outputDir: values["output-dir"],
    reuseAgentBuild: values["reuse-agent-build"] === true,
  };
}

export function resolveMcpAppsHostLaunch(electron, args, env) {
  // The Linux replay container runs as root; only the test container uses these arguments, and the way the local machine starts is unchanged.
  if (env.SPARK_E2E_CONTAINER !== "1") return { command: electron, args };
  // Electron keeps Chromium arguments; put them at the end, to avoid crowding out the root/profile that the fixture reads by position.
  const containerArgs = [...args, "--no-sandbox", "--disable-dev-shm-usage"];
  return env.DISPLAY
    ? { command: electron, args: containerArgs }
    : { command: "xvfb-run", args: ["--auto-servernum", electron, ...containerArgs] };
}

# 13 · Batch Tasks and Run Records

The CLI can serve as a task executor; data preparation, environment isolation, resource budgets and scoring are the responsibility of the external launcher. The containers, timeouts, patch extraction and scoring protocol of an off-the-shelf benchmark still need separate adaptation, and a successful prompt cannot be taken as the benchmark integration being complete.

## Which conditions to pin for each sample

Save the build commit or binary SHA-256, the CLI version and doctor output, the platform, the model and provider protocol, the non-sensitive model options, the task input, the workspace commit, the extension list, the tool filtering, the permission mode and the run time limit. Do not archive API Keys and login credentials.

Each independent sample uses its own working directory, user directory and data base directory. Changing only the sessionId or setting only `SPARK_STORAGE_DIR` is not enough to isolate personal config, plugins, memory and user instructions. An experiment that allows cross-turn reuse should record the reuse relationship explicitly.

## Cross-platform launch method

The following Node.js snippet shows the argument array and the child process environment. The real paths and task text are passed in by the caller; do not concatenate model output into a shell command. The example assumes the model config and run config have been written to the directory corresponding to `runHome`; for the specific format see [Configuration](03-config.md).

```js
import { spawn } from "node:child_process";

// These values are provided by the task launcher, and are not executed from model output.
const executable = process.argv[2]; // Absolute path of the SEA; for a Node bundle use the Node path
const workdir = process.argv[3];
const runHome = process.argv[4];
const prompt = process.argv[5];
if (![executable, workdir, runHome, prompt].every(Boolean)) {
  throw new Error("executable, workdir, runHome and prompt are required");
}

// In a real task, construct it from a controlled environment variable allowlist, and do not inherit personal credentials.
const env = {};
for (const [key, value] of Object.entries(process.env)) {
  if (/^(path|systemroot|windir|comspec|pathext|temp|tmp|tmpdir)$/i.test(key)) {
    env[key] = value;
  }
}
Object.assign(env, { HOME: runHome, USERPROFILE: runHome, SPARK_DATA_BASE_DIR: runHome });

const args = [
  // When using a Node bundle, first add the absolute path of spark.cjs here.
  "--prompt",
  prompt,
  "--cwd",
  workdir,
  "--mode",
  "yolo",
  "--disallowed-tools",
  "AskUserQuestion EnterPlanMode ExitPlanMode",
  "--output-format",
  "stream-json",
  "--no-color",
];
const child = spawn(executable, args, { cwd: workdir, env, shell: false });
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
child.on("error", (error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
child.on("close", (code, signal) => {
  process.stderr.write(`${JSON.stringify({ code, signal })}\n`);
  process.exitCode = code ?? 1;
});
```

This is only a launch snippet. A production launcher also needs to keep writing the stdout/stderr files, record the start and end times, limit disk usage, and have the container or process manager set the run time limit and terminate the whole process tree. Killing only the parent process and assuming all Bash, MCP and background tasks have ended is not enough. Verify the process tree cleanup on the target system.

`-p` does not exit before the background work ends, whatever the value of `--agent-always-background`: after the first turn ends, the process waits until there is no running background task (Agent, Bash, workflow) and no running or queued turn, and only then writes the result and exits. The turns triggered by completion notifications are also within the wait, so when the process exits the task artifacts have been fully written and scoring can begin. The wait has no timeout: a long-lived process the model starts in the background (such as a dev server) will make the run wait forever, and the run time limit is set by the launcher. `--target` and a `-p` starting with `/goal` or `/expert` take the command path, and likewise wait after the command returns; when a goal continuation meets a background task it is postponed first, and the notification turn continues inside the runtime, all of which is within the wait. Such runs output the `response` of the command itself, and do not collect the text of the later turns. When Ctrl-C or a launcher signal is received during the wait, the process writes no result: stdout is empty, the error is written to stderr, and the exit code is the value corresponding to the signal, so the launcher can tell an interruption from a normal end by looking at stdout alone. For the rules see [Headless runs of dwf launch](../../../../docs/dynamic-workflow/launch.md#headless-runs).

## How to judge a run

```text
Startup failure / cancelled / timeout -> save the failure evidence, do not judge it a success
Normal end -> parse the output -> check tool errors and task artifacts -> independent scoring
Independent scoring complete -> generate the sample status and score
```

Keep the `sessionId`, `traceId`, `turnId`, the raw exit code, the signal and the timeout status. The response of the JSON is the final answer; stream-json contains events and the final result. Neither is equivalent to a complete provider request/response, and even less automatically equivalent to a trainable conversation.

A resumed task should explicitly use `--resume`, and keep the same isolated data directory; do not let concurrent samples contend for the "most recent session" of `--continue`.

## Training trajectories and model-io

The default model-io log is used for diagnosis, and may use full/delta/tail representation, field trimming and retention by file size. A standalone CLI should not be assumed to have the App's full model-io retention option enabled. The production default limited retention is usually 64 MiB per file with the 3 most recent session files kept; the development default cap differs. Before collection starts, check the [retention policy](../../../../docs/model-io-full-retention-setting.md) of the current build.

The source repo provides a standalone test helper tool, not packaged into the production SEA. For an existing log in a compatible format, the conversion command is:

```sh
pnpm --filter @spark/prompt-trajectory model-io -- --input /absolute/path/to/model-io-session.jsonl --out /absolute/path/to/derived
```

By default the converter focuses on the main turns, expands the recoverable increments and handles them by continuous segment; it cannot restore a request that has been trimmed, overwritten or is missing. A non-incremental request also cannot be directly interpreted as a provider cache miss. For the output format and the recording tool notes see the [trajectory tool](../../tools/prompt-trajectory/README.md).

This time the above command was run on the default log generated by the current source, and got `model-io request.body must contain a messages array.`: the `request.body.messages` in the record has been trimmed away, and the converter requires that field. This path has not passed actual conversion acceptance, and cannot be used directly as a training data pipeline. Keep the raw log and the error; do not force the internal `request.messages` back into the provider request body to fake a complete record. In this run the default log was located in `.spark/cli/rollout/` of the isolated data directory.

The `record:prompt` of the same helper package was fixed on 2026-10-21, and verified recordable with a local mock upstream. Each recording uses a temporary home and `SPARK_STORAGE_DIR`, and does not read the user's skills, plugins and session store; before recording with a real model, you still need to provide `--model` and `--upstream-base-url` per the [trajectory tool](../../tools/prompt-trajectory/README.md).

When training data is needed, specify clearly the collection layer, the protocol, the message order, the correspondence between tool call and tool result, the failure sample policy and the privacy handling. Use a controlled provider to record the complete request/response, and verify consistency with the CLI tool events; do not collect only the final answer or have the model paraphrase the trajectory.

When collecting, point `api.baseUrl` in the [personal model config](03-config.md) to a recording service you manage yourself that is compatible with the selected protocol, then use the ordinary CLI to execute tasks. The recording service is responsible for forwarding and saving the real requests/responses; keep the streaming chunk order, associate calls and results by tool call ID, and exclude the authentication header. First verify the recording is complete with an inspectable tool task, then run the batch tasks. This flow does not depend on the repo helper package above.

## Verification scope

This guide was checked against the current source on 2026-10-14. The CLI was built on macOS arm64, and a local mock Chat Completions service was used to verify the personal provider config, ordinary JSON, stream-json, explicit session resume, Bash execution, plan denial and synchronous hook denial. It also verified the local plugin structure, skill and command discovery, and review/grant/revoke of project hook trust. The mock service verifies wiring and format, and does not represent real model performance. The default model-io log conversion did not pass, for the reason above; the helper package record:prompt was verified with a local mock upstream after being fixed on 2026-10-21.

This verification was done in the source workspace, and a complete open-source export tree was not separately built. Windows, Linux, all SEA targets, real providers, MCP remote authorization and full benchmark scoring were not accepted one by one in this doc update. Before use, run a minimal task per the target environment; do not read this guide as a statement that all platforms and extensions have been tested.

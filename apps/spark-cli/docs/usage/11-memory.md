# 11 · Instructions and Memory

`AGENTS.md` is an instruction provided by the user or the project, and Memory is the memory stored and fetched during runs. Both may affect the model input, but are controlled differently.

## AGENTS.md

The current instruction assembly merges `~/.spark/AGENTS.md` in the user directory with the project `AGENTS.md` found by the workspace lookup, user first, project after. The workspace scope and the current effective directory affect the lookup result; do not assume that the instruction file in every parent directory will be stacked, nor that the instruction file names of other products will be imported automatically.

When verifying whether an instruction has entered the context, use a controlled non-sensitive marker or check the actual request, and avoid relying on the model claiming "I have read it". Concurrent evaluations should use isolated user directories and a fixed workspace, and record the content hashes of these two instruction files.

## Memory switches

The overall memory capability is controlled by `features.memory`, and usage behavior is also controlled by `memory.use`. When a no-memory control group is needed, turn both off explicitly in the run config:

```json
{
  "features": { "memory": false },
  "memory": { "use": false }
}
```

An ordinary `--prompt` and `--target` do not turn on automatic memory extraction by default; this does not mean existing memory will not be read or affect the context. When isolation is needed, also use a brand-new user directory and data base directory.

## Memory experiments

```sh
spark --prompt "Execute this memory experiment task" --memory-bench --mode yolo --json
```

`--memory-bench` is only for prompt, and requires memory to be enabled first. It turns on automatic extraction, and waits for the extraction work to end before returning the result. By default there is no fixed deadline for waiting for the extraction; the experiment launcher should set its own run time limit and record the cancellation status.

Main task success does not guarantee extraction success. Observe the main task result, the extraction diagnostics and the later recall performance separately. A single-turn result, cross-turn learning and cross-task reuse should be designed as separate experiments, to avoid carrying the memory of the previous sample into the next independent sample.

Do not directly edit the active session database to clean up memory. Prefer creating a new data directory for the experiment; when memory needs to be kept for a cross-turn experiment, reuse it explicitly and record the reuse relationship.

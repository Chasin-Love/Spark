# 06 · Sessions

## Create and resume

An ordinary `--prompt` creates a new session by default. A successful JSON output contains `sessionId`; to resume, save it and pass it back explicitly:

```sh
spark --prompt "Continue checking the files from the previous step" --resume sess_example --cwd /absolute/path/to/task --mode yolo --json
```

Keep the same data directory and effective working directory. `--continue`/`-c` selects the most recent session of the current directory, and is mutually exclusive with `--resume`; concurrent tasks should not rely on "most recent" to associate results.

```text
First prompt -> new session -> save the sessionId and the run record
Later prompt + resume -> load history -> new turn -> save this run's record
```

Resuming does not mean the workspace files, external services and plugin state automatically return to the historical moment. When exact reproduction is needed, separately save the repo commit, file snapshots and the task environment. `traceId` and `turnId` should be recorded as is from each output, and do not assume that all identifiers stay unchanged after a cross-process resume.

## Goals and workflows

`--target "goal"` is mutually exclusive with `--prompt`; when an existing goal needs to be replaced, use `--target-replace` explicitly. It is not an equivalent way of writing "execute an ordinary prompt once". Evaluations usually use an ordinary prompt; when a goal or workflow needs to be advanced continuously, a termination condition should be set separately and its events saved.

The workflow modes of the current source are `disabled`, `onDemand`, `alwaysOn`, with the default disabled. Different modes change the model-visible tools and the run process, so do not mix them within one group of comparison experiments.

## Persistence and usage

The default CLI session database is at `~/.spark/cli/db/db.sqlite`, and can be redirected through config or environment variables. The database structure is an implementation detail; do not treat the SQL table structure in an old manual as a stable API, and even less directly delete or modify rows to "reset a task".

Use a read-only connection when you need to analyze the database; to back up an active SQLite database use the SQLite backup API, or first stop the related processes and handle the WAL file. Copying only the main file may miss records that have not yet been checkpointed.

The `usage` in the JSON reflects the usage statistics provided by this output. Different providers may report cache and reasoning tokens differently, and a missing value does not equal zero. Do not use this result to infer a whole session, a background task or the account bill.

The slash commands of the TUI differ from headless dispatch. For automated session switching use `--resume`, and for the model use the [config file](03-config.md); do not assume that all the slash commands in the TUI will be executed when stuffed into `--prompt`.

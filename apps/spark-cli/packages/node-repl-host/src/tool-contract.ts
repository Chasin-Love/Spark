// The old default equaled the 30-second page wait the model often uses; after a send with side effects succeeds it would be aborted before the result read.
// The execution layer and the model-visible copy share this constant, keeping real timeouts from drifting from the tools/list description.
export const NODE_REPL_DEFAULT_TIMEOUT_MS = 60_000;

// The MCP serverInfo was long hardcoded to 0.1.0, diverging from the plugin release version, so hosts could not tell
// which Browser Use runtime was actually loaded. On version bumps this value should sync with package.json.
// The version of the host itself, not of the browser-use plugin. Extracting the host into @spark/node-repl-host
// kept this number: it has always been the version the node_repl server declares; changing the number would be a pointless protocol change.
// Since then it follows the host contract (bridge members, tool surface), decoupled from the versions of the two plugins.
// Bumped to 0.5.0: the host contract itself changed this time (node_repl extracted from browser-use into its own seed unit,
// tool surface reshaped with the CUA node_repl SDK rebuild), so per the rule above it had to move. The number matching browser-use 0.5.0
// is only a coincidence of shared history, not coupling - both still version independently.
// Bumped to 0.6.0: the tool surface converged to just `js`; `js_reset` and `js_add_node_module_dir` were removed
// together with the moduleDirs capability. The former had been a fixed success-returning no-op since the fresh-kernel rework, and never-failing
// makes the model call it repeatedly (repeated calls keep consuming budget); the latter
// pushed a host responsibility onto the model - the model cannot know which node_modules to pass; only the skill docs could tell it,
// and the paths the docs know the host can inject itself. Both measured 0 real calls. When the host protocol changes, serverInfo must make it
// identifiable, otherwise the host cannot tell which generation of tool surface it is connected to.
// Bumped to 0.6.1: the browser bridge no longer rejects subagents by runtime_scope; subagents can also use Browser Use;
// installed users must switch to the new cache directory to get the new server.js.
// Bumped to 0.6.2: js results appended a no-progress hint per turn (same code, same result, call count), also needing a cache-directory switch to take effect; reverted in 0.7.1.
export const NODE_REPL_SERVER_VERSION = "0.7.1";

// The underlying capability of node_repl is generic JS, but the old copy never declared the model routing boundary, so non-browser tasks
// also wrongly picked this high-privilege tool. Browser Use and Computer Use are legitimate entries, so both server and tool copy must scope explicitly.
// The old "Import only" copy was read as a restricted runtime, so loading node:child_process was judged a sandbox escape; state honestly that it is not a sandbox.
// The routing ban cannot relax with it: js bypasses the guarded dangerous-command confirmation of Bash; a model using it as a shell bypasses confirmation.
const NODE_REPL_CAPABILITY_AND_ROUTING =
  "The code runs unsandboxed with the Spark agent's privileges and skips Bash's dangerous-command approval, " +
  "so never use it for shell, file, package inspection, or data processing work; use the dedicated tools. ";

export const NODE_REPL_SERVER_INSTRUCTIONS =
  "Browser Use and Computer Use only. Use `js` to run JavaScript in a fresh Node.js kernel when " +
  "the corresponding official skill instructs you to control a browser or computer. " +
  NODE_REPL_CAPABILITY_AND_ROUTING +
  `Calls default to a ${NODE_REPL_DEFAULT_TIMEOUT_MS} ms timeout. ` +
  "Always provide `title` as a short user-facing description in the user's language. " +
  "Every `js` call starts fresh.";

export const JS_TOOL_DESCRIPTION =
  "Browser Use and Computer Use only. Run JavaScript in a fresh Node.js kernel with top-level await as " +
  "instructed by the corresponding official skill to control a browser or computer. " +
  NODE_REPL_CAPABILITY_AND_ROUTING +
  "Always provide the required `title` as a short " +
  "user-facing description in the user's language without implementation terms. If `timeout_ms` is omitted, execution times out " +
  `after ${NODE_REPL_DEFAULT_TIMEOUT_MS} ms. If the code may take more than 30000 ms including all awaited operations, you MUST set \`timeout_ms\` to at least the estimated total runtime plus 15000 ms; split the work into multiple calls if that exceeds the 120000 ms maximum. ` +
  "Use `nodeRepl.write(value)` for text and `await nodeRepl.emitImage(imageLike)` for images. " +
  "Bootstrap the requested official capability in every call.";

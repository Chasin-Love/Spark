// After exporting logs, every JSONL line (model-io replay, CLI logs) is still valid JSON, and no secret appears in the archive.
// Root cause: export redaction once edited JSON text directly with text regexes, producing unescaped quotes or bare placeholders that made the whole line unparseable.
// A formal case (promoted from manual-review/pending on 2026-11-09), sending no model requests. Run standalone:
//   pnpm --filter @spark/desktop test:e2e -- --spec './test/e2e/feedback/logs/export-logs-jsonl-redaction.test.ts'
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TID_TASK_SETTINGS_BUTTON, TID_WORKSPACE_HELP_MENU_TRIGGER } from "@spark/shared/test-ids";
import yauzl from "yauzl";
import { DEFAULT_WORKSPACE, waitForWorkspaceApp } from "#e2e/helpers/desktop-app";

const ROLLOUT_FILE = "model-io-e2e-redaction.jsonl";
// Text lines that cannot be parsed (app/CLI text logs) follow another rule set, covered in a separate file.
const RAW_LOG_FILE = "e2e-redaction-raw.log";
const REDACTED = "***REDACTED***";
// Pure-numeric password: a number under a sensitive key must be redacted, and that digit string must not appear anywhere else in the archive.
const NUMERIC_SECRET = 123456;
// Quotes and backslashes inside a connection-string password are content, not JSON syntax. The marker string itself contains no special characters,
// so escaping in JSONL cannot hide it from the includes check.
const CONNECTION_PASSWORD_MARKERS = {
  single: "e2e-conn-pw-single",
  double: "e2e-conn-pw-double",
  backslash: "e2e-conn-pw-backslash",
  rawSingle: "e2e-conn-pw-raw-single",
  rawEscaped: "e2e-conn-pw-raw-escaped",
  rawDoubleQuotes: "e2e-conn-pw-raw-double-quotes",
};
// Other credential shapes in the raw text: a query value with two double quotes, an object value under a sensitive key, a Bearer with a backslash.
const RAW_TEXT_MARKERS = {
  query: "e2e-raw-query-token",
  object: "e2e-raw-object-secret",
  bearer: "e2e-raw-bearer-token",
};
// Credentials placed in object keys (connection string, token-bearing URL, Bearer): keys are redacted by value shape too.
const KEY_MARKERS = {
  connection: "e2e-key-conn-pw",
  query: "e2e-key-query-token",
  bearer: "e2e-key-bearer-token",
};
// An object keyed by credentials under a sensitive parent field: the keys themselves are credentials, with no connection string, URL, Bearer or similar shape.
const SENSITIVE_PARENT_KEY_MARKERS = {
  map: "e2e-sensitive-map-key",
  array: "e2e-sensitive-array-key",
  collideA: "e2e-sensitive-collide-key-a",
  collideB: "e2e-sensitive-collide-key-b",
};
// A line whose top level is a JSON string: the inner credentials were escaped once.
const TOP_LEVEL_STRING_MARKER = "e2e-top-level-string-password";
// In lines that need rewriting: integers beyond 2^53, spellings like `1.50`, and `__proto__` keys must be preserved verbatim.
const PRESERVED_LITERALS_MARKER = "e2e-preserved-literals-password";
// Sensitive values in an ultra-deep JSONL line: the whole line is replaced with a placeholder line, the original values must not enter the archive.
const DEEP_JSON_MARKER = "e2e-deep-json-password";
const DEEP_JSON_LEVELS = 5000;
// A large object under a sensitive parent field: every key is redacted to the same placeholder, and trying ordinals from scratch one by one is O(n^2),
// so this one line would synchronously stall the main process for tens of seconds and the export would miss its archive (the 30-second export cap below is the time budget).
const LARGE_SENSITIVE_KEY_PREFIX = "e2e-large-sensitive-key-";
const LARGE_SENSITIVE_KEY_COUNT = 30_000;
const SECRETS = [
  "e2e-secret-token-value",
  "e2e-query-key-value",
  "e2e-bearer-token-value",
  "e2e-nested-api-key",
  "e2e-db-password",
  ...Object.values(CONNECTION_PASSWORD_MARKERS),
  ...Object.values(RAW_TEXT_MARKERS),
  ...Object.values(KEY_MARKERS),
  ...Object.values(SENSITIVE_PARENT_KEY_MARKERS),
  TOP_LEVEL_STRING_MARKER,
  PRESERVED_LITERALS_MARKER,
  DEEP_JSON_MARKER,
  LARGE_SENSITIVE_KEY_PREFIX,
];
const connectionString = (password: string) => `postgres://admin:${password}@db.example.com/app`;
const REDACTED_CONNECTION_STRING = `postgres://${REDACTED}:${REDACTED}@db.example.com/app`;

// Build samples covering the shapes that once invalidated lines: numeric counts, object values, URL queries, a Bearer inside escaped JSON,
// JSON nested inside strings, connection strings with trailing fields; and numbers under sensitive keys (direct values, array elements).
const ROLLOUT_LINES = [
  {
    usage: {
      cache_read_input_tokens: 5,
      cache_creation_input_tokens: 7,
      completion_tokens_details: { reasoning_tokens: 0 },
      prompt_tokens_details: { cached_tokens: 3 },
      prompt_cache_hit_tokens: 4,
    },
    max_output_tokens: 8192,
    maxOutputTokens: 4096,
  },
  { hasAuth: true, authType: null, auth: { scheme: "bearer", token: SECRETS[0] } },
  { url: `https://api.example.com/v1/models?key=${SECRETS[1]}`, status: 200 },
  {
    body: JSON.stringify({ headers: { Authorization: `Bearer ${SECRETS[2]}` } }),
    tail: "end",
  },
  { body: JSON.stringify({ api_key: SECRETS[3], model: "glm" }) },
  { dsnHint: `postgres://admin:${SECRETS[4]}@db.example.com/app`, email: "dev@example.com" },
  { password: NUMERIC_SECRET },
  { token: [NUMERIC_SECRET] },
  // A connection string in an ordinary field, the password containing single quote / double quote / backslash, placed in message, a nested JSON string and long text respectively.
  { message: connectionString(`ex'${CONNECTION_PASSWORD_MARKERS.single}`), next: "keep" },
  {
    body: JSON.stringify({
      url: connectionString(`ex"${CONNECTION_PASSWORD_MARKERS.double}`),
      model: "glm",
    }),
  },
  {
    message: `failed: ${connectionString(`ex\\${CONNECTION_PASSWORD_MARKERS.backslash}`)} (retry)`,
  },
  {
    [connectionString(KEY_MARKERS.connection)]: { ok: 1 },
    [`https://api.example.com/x?token=${KEY_MARKERS.query}&page=2`]: 1,
    [`Bearer ${KEY_MARKERS.bearer}`]: true,
  },
  JSON.stringify({ password: TOP_LEVEL_STRING_MARKER, model: "glm" }),
  {
    token: { [SENSITIVE_PARENT_KEY_MARKERS.map]: { expiresAt: 12345 } },
    credentials: [{ [SENSITIVE_PARENT_KEY_MARKERS.array]: true }],
    secrets: {
      [SENSITIVE_PARENT_KEY_MARKERS.collideA]: "v1",
      [SENSITIVE_PARENT_KEY_MARKERS.collideB]: "v2",
    },
    plain: { keep: "me", n: 1 },
  },
];
// JSON.stringify cannot produce integers above 2^53 or `1.50`, so this line is written as text directly.
const PRESERVED_LITERALS_LINE = `{"requestId":9223372036854775807,"ts":1.50,"__proto__":{"a":1},"password":"${PRESERVED_LITERALS_MARKER}"}`;
const LARGE_SENSITIVE_LINE = JSON.stringify({
  token: Object.fromEntries(
    Array.from({ length: LARGE_SENSITIVE_KEY_COUNT }, (_, index) => [
      `${LARGE_SENSITIVE_KEY_PREFIX}${index}`,
      { expiresAt: index },
    ]),
  ),
  n: 1,
});
// 5000 levels of nesting: recursing layer by layer would stack-overflow and interrupt the whole export. Concatenate the text directly, and the test process itself must not JSON.stringify it,
// otherwise the WDIO worker's stack overflows first. Written as the last line of the rollout file.
const DEEP_JSON_LINE = `${"[".repeat(DEEP_JSON_LEVELS)}${JSON.stringify({ password: DEEP_JSON_MARKER })}${"]".repeat(DEEP_JSON_LEVELS)}`;

// Raw text lines (unparseable):
// - password with a single quote; in truncated JSON the password contains an escaped `\"`, and the owner field after it must not be swallowed by the connection-string rule;
// - password and query value containing two unescaped double quotes;
// - object values under a sensitive key (inner key names not sensitive), and a Bearer with a backslash in its value.
const RAW_LOG_LINES = [
  `[info] connect ${connectionString(`ex'${CONNECTION_PASSWORD_MARKERS.rawSingle}`)} failed`,
  `[info] cfg {"url":"${connectionString(`ex\\"${CONNECTION_PASSWORD_MARKERS.rawEscaped}`)}","owner":"dev@example.com"`,
  `[info] connect ${connectionString(`p"a"s${CONNECTION_PASSWORD_MARKERS.rawDoubleQuotes}`)} failed`,
  `[info] GET https://api.example.com/v1/x?token=p"a"s${RAW_TEXT_MARKERS.query}&page=2`,
  `{"token":{"value":"${RAW_TEXT_MARKERS.object}"},"n":1`,
  `[info] header Bearer ab\\${RAW_TEXT_MARKERS.bearer} sent`,
];

function readZipEntries(archivePath: string): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true }, (openError, zip) => {
      if (openError || !zip) return reject(openError ?? new Error("无法打开归档"));
      const entries = new Map<string, string>();
      zip.on("error", reject);
      zip.on("end", () => resolve(entries));
      zip.on("entry", (entry: yauzl.Entry) => {
        if (entry.fileName.endsWith("/")) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return reject(streamError ?? new Error("无法读取条目"));
          const chunks: Buffer[] = [];
          stream.on("data", (chunk: Buffer) => chunks.push(chunk));
          stream.on("error", reject);
          stream.on("end", () => {
            entries.set(entry.fileName, Buffer.concat(chunks).toString("utf8"));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

function findEntry(entries: Map<string, string>, suffix: string): string {
  for (const [name, content] of entries) if (name.endsWith(suffix)) return content;
  throw new Error(`归档中没有 ${suffix}`);
}

async function enterWorkspace(): Promise<void> {
  await browser.waitUntil(
    async () => {
      if (await $('[data-testid="onboarding-page"]').isDisplayed()) await browser.keys("Escape");
      return $(`[data-testid="${TID_TASK_SETTINGS_BUTTON}"]`).isExisting();
    },
    { timeout: 30_000, timeoutMsg: "首次使用引导关闭后未进入工作区" },
  );
  await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30_000);
}

async function exportLogsFromHelpMenu(): Promise<string> {
  // Only the system file browser is intercepted; the menu, preload, IPC and the main process's packaging and redaction all go through the real chain.
  const reveal = await browser.electron.mock("shell", "showItemInFolder");
  await reveal.mockReturnValue(undefined);
  try {
    const triggers = await $$(`[data-testid="${TID_WORKSPACE_HELP_MENU_TRIGGER}"]`);
    for (const trigger of triggers) {
      if (await trigger.isDisplayed()) {
        await trigger.waitForClickable();
        await trigger.click();
        break;
      }
    }
    await $('[role="menu"]').waitForDisplayed();
    // The isolated HOME's UI language is not pinned, so locate the same menu item by both Chinese and English copy.
    for (const item of await $$('[role="menuitem"]')) {
      if (/Export logs|导出日志/.test(await item.getText())) {
        await item.click();
        break;
      }
    }
    await browser.waitUntil(
      async () => {
        await reveal.update();
        return reveal.mock.calls.length === 1;
      },
      { timeout: 30_000, timeoutMsg: "点击导出日志后未生成归档" },
    );
    return String(reveal.mock.calls[0]?.[0]);
  } finally {
    await reveal.mockRestore();
  }
}

describe("导出日志 JSONL 脱敏", () => {
  const homeDir = process.env.SPARK_E2E_HOME_DIR;
  const rolloutDir = homeDir ? join(homeDir, ".spark", "cli", "rollout") : "";
  const cliLogDir = homeDir ? join(homeDir, ".spark", "cli", "log") : "";

  before(async () => {
    if (!homeDir) throw new Error("缺少 SPARK_E2E_HOME_DIR，无法在隔离 HOME 中放置样本");
    await mkdir(rolloutDir, { recursive: true });
    await writeFile(
      join(rolloutDir, ROLLOUT_FILE),
      `${[
        ...ROLLOUT_LINES.map((line) => JSON.stringify(line)),
        PRESERVED_LITERALS_LINE,
        LARGE_SENSITIVE_LINE,
        DEEP_JSON_LINE,
      ].join("\n")}\n`,
      "utf8",
    );
    await mkdir(cliLogDir, { recursive: true });
    await writeFile(join(cliLogDir, RAW_LOG_FILE), `${RAW_LOG_LINES.join("\n")}\n`, "utf8");
    await enterWorkspace();
  });

  after(async () => {
    if (rolloutDir) await rm(join(rolloutDir, ROLLOUT_FILE), { force: true });
    if (cliLogDir) await rm(join(cliLogDir, RAW_LOG_FILE), { force: true });
  });

  it("ELR-01 每行 JSON.parse 通过，密钥被替换，非敏感上下文保留", async function () {
    this.timeout(90_000);
    const archivePath = await exportLogsFromHelpMenu();
    expect(archivePath).toMatch(/zcode-logs-[^/\\]+\.zip$/);
    const entries = await readZipEntries(archivePath);
    const exported = findEntry(entries, `rollout/${ROLLOUT_FILE}`);

    const lines = exported.split("\n").filter((line) => line.length > 0);
    expect(lines).toHaveLength(ROLLOUT_LINES.length + 3);
    const parsed = lines.map((line, index) => {
      try {
        return JSON.parse(line) as Record<string, unknown>;
      } catch (error) {
        throw new Error(`导出后第 ${index + 1} 行不是合法 JSON：${String(error)}`);
      }
    });
    // No entry in the whole archive may retain a mock credential, not just the files holding samples.
    for (const [name, content] of entries) {
      for (const secret of SECRETS) {
        expect({ name, leaked: content.includes(secret) }).toEqual({ name, leaked: false });
      }
    }
    // Pure numbers may coincidentally appear in other entries (pid, durations), so check only inside the sample files.
    expect(exported).not.toContain(String(NUMERIC_SECRET));

    // Counts are preserved verbatim (usage keys in the whitelist must not be collateral damage of "redact numbers under sensitive keys");
    // booleans and null under sensitive keys cannot carry credentials, so they are kept too, showing in troubleshooting whether they were set.
    expect(parsed[0]).toEqual(ROLLOUT_LINES[0]);
    expect(parsed[1]).toMatchObject({ hasAuth: true, authType: null });
    expect(parsed[2]).toMatchObject({ status: 200 });
    expect(parsed[3]).toMatchObject({ tail: "end" });
    // Nested JSON strings are still parseable after redaction.
    expect(JSON.parse(String(parsed[4]?.body))).toMatchObject({ model: "glm" });
    expect(parsed[5]).toMatchObject({ email: "dev@example.com" });
    // Numbers under sensitive keys are replaced with string placeholders, and array elements inherit the parent key's sensitivity.
    expect(parsed[6]).toEqual({ password: REDACTED });
    expect(parsed[7]).toEqual({ token: [REDACTED] });
    // Quotes and backslashes in the decoded string are password content: redact the whole password segment, keeping scheme, host and adjacent fields.
    expect(parsed[8]).toEqual({ message: REDACTED_CONNECTION_STRING, next: "keep" });
    expect(JSON.parse(String(parsed[9]?.body))).toEqual({
      url: REDACTED_CONNECTION_STRING,
      model: "glm",
    });
    expect(parsed[10]).toEqual({ message: `failed: ${REDACTED_CONNECTION_STRING} (retry)` });
    // Credentials in object keys are redacted by value shape, scheme, host and the non-sensitive parts kept.
    expect(parsed[11]).toEqual({
      [REDACTED_CONNECTION_STRING]: { ok: 1 },
      [`https://api.example.com/x?token=${REDACTED}&page=2`]: REDACTED,
      [`Bearer ${REDACTED}`]: true,
    });
    // Top-level JSON string lines: the inner JSON is redacted structurally, then encoded back into a string.
    expect(JSON.parse(String(parsed[12]))).toEqual({ password: REDACTED, model: "glm" });
    // Keys under a sensitive parent field are also replaced with placeholders (including objects inside arrays), duplicates getting ordinals so they do not overwrite each other;
    // booleans are kept as before, and ordinary objects under non-sensitive parent fields are left untouched.
    expect(parsed[13]).toEqual({
      token: { [REDACTED]: { [REDACTED]: REDACTED } },
      credentials: [{ [REDACTED]: true }],
      secrets: { [REDACTED]: REDACTED, [`${REDACTED} (2)`]: REDACTED },
      plain: { keep: "me", n: 1 },
    });
    // In rewritten lines, numbers are written back by their original literals, and `__proto__` keys are not swallowed by the prototype setter.
    expect(lines[ROLLOUT_LINES.length]).toBe(
      `{"requestId":9223372036854775807,"ts":1.50,"__proto__":{"a":1},"password":"${REDACTED}"}`,
    );
    // Large sensitive object: every key is replaced with a placeholder with distinct ordinals, none lost; values are redacted as usual, adjacent fields kept.
    const largeToken = parsed[ROLLOUT_LINES.length + 1]?.token as Record<string, unknown>;
    const largeKeys = Object.keys(largeToken);
    expect(largeKeys).toHaveLength(LARGE_SENSITIVE_KEY_COUNT);
    expect(largeKeys[0]).toBe(REDACTED);
    expect(largeKeys[LARGE_SENSITIVE_KEY_COUNT - 1]).toBe(
      `${REDACTED} (${LARGE_SENSITIVE_KEY_COUNT})`,
    );
    expect(largeToken[REDACTED]).toEqual({ [REDACTED]: REDACTED });
    expect(parsed[ROLLOUT_LINES.length + 1]).toMatchObject({ n: 1 });
    // An ultra-deep line is replaced wholesale with a still-parseable explanatory placeholder, so the export is not interrupted.
    expect(parsed[ROLLOUT_LINES.length + 2]).toMatchObject({
      exportRedaction: expect.stringContaining("nested deeper than"),
    });

    // Raw text lines: the password is replaced; the owner in the truncated JSON is not swallowed by the connection-string rule.
    const rawLines = findEntry(entries, `cli/log/${RAW_LOG_FILE}`)
      .split("\n")
      .filter((line) => line.length > 0);
    expect(rawLines).toEqual([
      `[info] connect ${REDACTED_CONNECTION_STRING} failed`,
      `[info] cfg {"url":"${REDACTED_CONNECTION_STRING}","owner":"dev@example.com"`,
      `[info] connect ${REDACTED_CONNECTION_STRING} failed`,
      `[info] GET https://api.example.com/v1/x?token=${REDACTED}&page=2`,
      `{"token":"${REDACTED}","n":1`,
      `[info] header Bearer ${REDACTED} sent`,
    ]);
  });
});

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ts = require("typescript") as typeof import("typescript");
const pk = resolve(import.meta.dirname, "../..");
const CJK = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af\u0400-\u04ff]/;
const SKIP_DIRS = new Set(["node_modules", "dist", "out", "locales", "test", "e2e"]);
// Files where Chinese text is a key, a font name, a feedback label sent as an id, or code of another language.
const ALLOW =
  /(project-access-token-client|feedback|ChatErrorBanner|TaskListItem|WorkspaceHeaderSections|helpMenuActions|task-row|RemoteConnectionConnec|SessionSubscriptionErrorPanel|conversationTelemetryParity|providerBusinessError|presentationPdfPrintExport|memoryUpdatedAt|codingPlanEmbeddedWebview|patchDiffOptions|onboardingMeshRenderer|browserPlaywright|WebmRecorder|windows|forceUpdatePrompt|offPeakMockGateway|taskIndexRepo|builtinSkillI18n|savedWorkflowLaunchPrompt|errors\.ts)/;

function walk(dir: string, out: string[]) {
  for (const f of readdirSync(dir)) {
    if (SKIP_DIRS.has(f)) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(f) && !/\.test\./.test(f)) out.push(p);
  }
}

function skipContext(n: import("typescript").Node): boolean {
  const p = n.parent;
  if (!p) return false;
  if (ts.isCaseClause(p) || ts.isLiteralTypeNode(p) || ts.isElementAccessExpression(p) || ts.isBindingElement(p)) return true;
  if (ts.isBinaryExpression(p) && /^(===|!==|==|!=)$/.test(p.operatorToken.getText())) return true;
  if (ts.isCallExpression(p) && /\.(includes|startsWith|endsWith|indexOf|test|match|replace|split)$/.test(p.expression.getText())) return true;
  // Matcher-key arrays: `aliases: [...]` entries are input matchers (what the user may type),
  // not display text. Same class as the comparisons above: botsService reply-granularity aliases.
  if (
    ts.isArrayLiteralExpression(p) &&
    ts.isPropertyAssignment(p.parent) &&
    ts.isIdentifier(p.parent.name) &&
    p.parent.name.text === "aliases"
  )
    return true;
  return false;
}

describe("patch 5d: no Chinese, Japanese, Korean or Russian string literals in code", () => {
  it("every runtime string literal is English, outside the small allow list", () => {
    const offenders: string[] = [];
    for (const root of ["desktop/src", "services/src", "shared/src", "server/src", "ui/src", "web/src", "web-share/src", "provider/src", "provider-node/src", "rpc/src", "client/src", "session-control/src", "share-ui/src"]) {
      const files: string[] = [];
      walk(resolve(pk, root), files);
      for (const file of files) {
        if (ALLOW.test(file)) continue;
        const text = readFileSync(file, "utf8");
        if (!CJK.test(text)) continue;
        const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        const visit = (n: import("typescript").Node) => {
          if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n)) && CJK.test(n.text) && !skipContext(n)) {
            offenders.push(`${file.slice(pk.length + 1)}: ${n.text.slice(0, 50)}`);
          }
          ts.forEachChild(n, visit);
        };
        visit(sf);
      }
    }
    expect(offenders).toEqual([]);
  }, 60000);
});

describe("patch 5f: protocol values that must stay in their original form", () => {
  const src = (p: string) => readFileSync(resolve(pk, p), "utf8");
  it("every Chinese ticket status in the shared type is still compared by its original text", () => {
    const type = src("shared/src/feedback.ts");
    const statuses = [...type.matchAll(/\|\s*"([^"]*[\u4e00-\u9fff][^"]*)"/g)].map((m) => m[1]);
    expect(statuses.length).toBeGreaterThanOrEqual(9);
    const client = src("services/src/feedback/feedbackHttpClient.ts");
    for (const v of ["已归档", "已提交"]) expect(client).toContain(`"${v}"`);
    expect(client).not.toMatch(/return "(Archived|Submitted)"/);
    // v67: feedbackTimeline.tsx was deleted in the authorized dead-code sweep;
    // its status-text comparisons are gone with it. Guard against silent return:
    expect(existsSync(resolve(pk, "ui/src/feedback/feedbackTimeline.tsx"))).toBe(false);
  });
  it("section titles and summary ids that other code matches by text are original", () => {
    expect(src("ui/src/feedback/feedbackSubmissionJob.ts")).toContain('"Feedback submitted"');
    expect(src("ui/src/feedback/feedbackSubmitDescription.ts")).toContain('"用户原始描述"');
    expect(src("ui/src/feedback/feedbackUserView.ts")).toContain('"用户原始描述"');
  });
  it("non-retryable error patterns keep English and the Chinese originals", () => {
    const e = src("shared/src/errors.ts");
    for (const v of ["binary not found", "binary 未找到", "进程启动失败", "initialize 超时"]) expect(e).toContain(`"${v}"`);
  });
});


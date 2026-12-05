import { SCRIPT_PRELUDE_LENGTH, type ScriptLoc } from "../compiler/compile.js";
import { holePrefixOf } from "./hole-id.js";
import type { SiteTable } from "./sites.js";

/**
 * The two plain-text tools of the completion service (execution-engine.md "The fill service checks"): splicing a function body into
 * a hole call, and the stability recheck of the site table before and after completion. Neither touches the engine or journal; the run service calls them in order.
 */

/** The splice result: the new text, the script line number (1-based) of the first inserted line, and the inserted line count. */
export interface SplicedHoleBody {
  text: string;
  insertedAtLine: number;
  insertedLines: number;
}

/** How many extra spaces the function body is indented relative to the call indentation. */
const BODY_EXTRA_INDENT = 2;

/**
 * Splices `body` into the hole call as the last argument: inserts `, async () => {\n<body>\n}` right after **the end of the last argument**,
 * each body line indented two more than the call line, the closing brace at the call indentation. Returns `undefined` when the hole is not in the table
 * or already has a function body - completing an already-completed hole is not something a splice can express.
 *
 * The insertion point is the end of the last argument, not before the closing paren: in the first live run on 2026-09-28 the main agent wrote, prettier-style,
 * `hole<T>(\n  "name",\n  \`hint\`,\n);` - a trailing comma after the hint - and inserting before the closing paren yields `, , async`,
 * four syntax errors all anchored on the draft, which was not at fault. Inserted after the end of the argument, the original trailing comma and newline stay after the function body
 * (`}, \n)`), still a legal call; a comment between the argument and the closing paren is likewise kept as-is.
 *
 * `insertedAtLine` is the line number of the first body line in the new script (`, async () => {` stays on the line where the last argument
 * ends), `insertedLines` is the added newline count (body lines + the closing-brace line): diagnostics are split by these two numbers into "inside the completed
 * file" and "inside the draft".
 */
export function spliceHoleBody(
  scriptText: string,
  table: SiteTable,
  holeSiteId: string,
  body: string,
): SplicedHoleBody | undefined {
  const site = table.holes.find((hole) => hole.id === holeSiteId);
  if (site === undefined || site.body !== undefined) return undefined;
  const lastArg = site.call.arguments[site.call.arguments.length - 1];
  if (lastArg === undefined) return undefined;
  const insertAt = lastArg.getEnd() - SCRIPT_PRELUDE_LENGTH;
  const lineStart = scriptText.lastIndexOf("\n", site.call.getStart() - SCRIPT_PRELUDE_LENGTH) + 1;
  const indent = /^[ \t]*/.exec(scriptText.slice(lineStart))?.[0] ?? "";
  const bodyIndent = `${indent}${" ".repeat(BODY_EXTRA_INDENT)}`;
  const bodyLines = body.replace(/\r?\n$/, "").split(/\r?\n/);
  const inserted = [
    ", async () => {",
    ...bodyLines.map((line) => (line.trim() === "" ? "" : `${bodyIndent}${line}`)),
    `${indent}}`,
  ];
  const before = scriptText.slice(0, insertAt);
  const text = `${before}${inserted.join("\n")}${scriptText.slice(insertAt)}`;
  const callLine = before.split("\n").length; // The line where the last argument ends (1-based)
  return { insertedAtLine: callLine + 1, insertedLines: inserted.length - 1, text };
}

/** The stability-recheck result: pass, or one sentence naming which id changed where. */
export type SiteStability = { ok: true } | { ok: false; detail: string };

interface LocatedSite {
  id: string;
  loc: ScriptLoc;
}

function everySite(table: SiteTable): LocatedSite[] {
  return [
    ...table.asks,
    ...table.actors,
    ...table.worldReads,
    ...table.joins,
    ...table.reports,
    ...table.artifacts,
    ...table.holes,
  ].map((site) => ({ id: site.id, loc: site.loc }));
}

/**
 * Site-table stability before and after completion (the site id stability rule of docs/analysis.md "Sites", extended to "adding a function body"):
 * every id (of every kind) in `before` is in `after`, at an unchanged position or - when landing after the insertion point - shifted down by
 * `insertedLines`; every id in `after` that `before` lacks is one this completion wrote: carrying the `<holeSiteId>/`
 * prefix, or being a hole newly left in the function body (its `fill` chain reaching `holeSiteId`) and the sites inside it. Any clause failing is
 * the host fault (the analyzer numbering rule broken), and a run must not receive an id it cannot join.
 *
 * Sites on the same line as the insertion point, after it (`await hole(...); agent("a")` written on one line), shift in line number but
 * change in column: that line compares line numbers only.
 */
export function checkSiteStability(
  before: SiteTable,
  after: SiteTable,
  holeSiteId: string,
  insertedAtLine: number,
  insertedLines: number,
): SiteStability {
  const afterById = new Map(everySite(after).map((site) => [site.id, site.loc]));
  const parenLine = insertedAtLine - 1;
  for (const site of everySite(before)) {
    const moved = afterById.get(site.id);
    if (moved === undefined)
      return { detail: `site ${site.id} vanished after the fill`, ok: false };
    const shifted = site.loc.line >= parenLine;
    const expectedLine = shifted ? site.loc.line + insertedLines : site.loc.line;
    const sameLine =
      moved.line === expectedLine || (site.loc.line === parenLine && moved.line === site.loc.line);
    const sameColumn = site.loc.line === parenLine || moved.column === site.loc.column;
    if (!sameLine || !sameColumn) {
      return {
        detail:
          `site ${site.id} moved from ${site.loc.line}:${site.loc.column} to ${moved.line}:${moved.column}` +
          ` (expected line ${expectedLine})`,
        ok: false,
      };
    }
  }
  const known = new Set(everySite(before).map((site) => site.id));
  // Holes this completion wrote: the `fill` chain leads all the way to the completed hole (ones re-left inside the body, and ones filled inline inside it).
  const fillOf = new Map(after.holes.map((hole) => [hole.id, hole.fill]));
  const writtenByFill = (holeId: string): boolean => {
    for (let cur: string | undefined = holeId; cur !== undefined; cur = fillOf.get(cur)) {
      if (cur === holeSiteId) return true;
    }
    return false;
  };
  for (const site of everySite(after)) {
    if (known.has(site.id)) continue;
    const owner = holePrefixOf(site.id) ?? site.id;
    if (!writtenByFill(owner)) {
      return { detail: `site ${site.id} appeared outside the fill of ${holeSiteId}`, ok: false };
    }
  }
  return { ok: true };
}

// E2E extension fixture (docs/plugins/extension-host.md sections 17.3, 17.5, P3b): pure JS, no build needed.
// - Subscribe to the session list: log event kind, rev, row count and seed session count (titles start with E2E_READS_SEED_).
// - Limit probe (once per isolated HOME): with 9 seed sessions in the list, subscribe to rows for 9 different sessions;
//   the first 8 should receive reset, the 9th should end with limit-exceeded. Then unsubscribe all.
// - Observe the most recent non-seed session: subscribe to rows and session state, and call readRows once when the test marker first appears in the mirror. The rows view shows the mirrored rows.
// - Long history (prefer sessions whose titles start with E2E_READS_HISTORY): the row mirror keeps only a tail window; after the first reset, page backward with
//   readRows({ beforeRowId }) until hasMore is false, recording window rows, page count, total rows and whether it paged back to the first round.
// The log records only counts, kinds and whether the test marker is present, no bodies. Runtime evidence goes to the log (E2E_READS_*).
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";

const SEED_PREFIX = "E2E_READS_SEED_";
const MARKER = "E2E_EXT_READS";
const REPLY = "deepseek-e2e-ok";
const PROBE_COUNT = 9;
const HISTORY_PREFIX = "E2E_READS_HISTORY";
const HISTORY_FIRST = "E2E_READS_HISTORY_ASK_001";
const HISTORY_PAGE_LIMIT = 20;

const textOf = (row) => (typeof row.text === "string" ? row.text : "");
const hasMarker = (rows) => rows.some((row) => textOf(row).includes(MARKER));
const hasReply = (rows) => rows.some((row) => textOf(row).includes(REPLY));
const kindsOf = (rows) => [...new Set(rows.map((row) => row.kind))].sort().join(",");
const hasHistoryFirst = (rows) => rows.some((row) => textOf(row).includes(HISTORY_FIRST));

export async function activate(ctx) {
  const root = join(ctx.extension.path, "..");
  await writeFile(
    join(root, "e2e-ext-reads-state.json"),
    JSON.stringify({ pid: process.pid, activatedAt: Date.now() }),
  );
  const probeFlag = join(root, "e2e-ext-reads-probed");
  const stateUri = `ui://${ctx.extension.id}/state`;
  const views = new Set();
  const sessions = new Map();
  let watched = null;
  let probing = false;
  const notify = () => {
    for (const view of views) view.notify(stateUri);
  };

  /** Page backward from the earliest row in the mirror window until hasMore is false. */
  const pageHistory = async (sessionId, windowRows) => {
    let before = Math.min(...windowRows.map((row) => row.rowId));
    let pages = 0;
    let total = windowRows.length;
    let hasMore = true;
    let hasFirst = hasHistoryFirst(windowRows);
    while (hasMore && pages < 50) {
      const result = await ctx.sessions.readRows({
        sessionId,
        beforeRowId: before,
        limit: HISTORY_PAGE_LIMIT,
      });
      pages += 1;
      total += result.rows.length;
      hasMore = result.hasMore;
      if (hasHistoryFirst(result.rows)) hasFirst = true;
      if (result.rows.length === 0) break;
      before = result.rows[0].rowId;
    }
    ctx.log.info(
      `E2E_READS_HISTORY session=${sessionId} window=${windowRows.length} windowHasFirst=${hasHistoryFirst(windowRows)} pages=${pages} total=${total} hasFirst=${hasFirst} hasMore=${hasMore}`,
    );
  };

  const watch = (sessionId, reason, title) => {
    if (watched?.sessionId === sessionId) return;
    watched?.dispose();
    const state = {
      sessionId,
      rows: new Map(),
      events: [],
      phase: null,
      readRows: null,
      paged: false,
    };
    const isHistory = title.startsWith(HISTORY_PREFIX);
    const rowsSub = ctx.sessions.onDidChangeRows(
      { sessionId },
      (event) => {
        if (event.kind === "reset") state.rows = new Map(event.rows.map((row) => [row.rowId, row]));
        if (event.kind === "reset" && isHistory && !state.paged && event.rows.length > 0) {
          state.paged = true;
          pageHistory(sessionId, event.rows).catch((error) =>
            ctx.log.info(
              `E2E_READS_HISTORY session=${sessionId} error=${error?.code ?? "unknown"}`,
            ),
          );
        } else if (event.kind === "rows") {
          for (const row of event.upserted) state.rows.set(row.rowId, row);
        }
        state.events.push(event.kind);
        const rows = [...state.rows.values()];
        ctx.log.info(
          `E2E_READS_ROWS session=${sessionId} kind=${event.kind} rows=${rows.length} kinds=${kindsOf(rows)} marker=${hasMarker(rows)} reply=${hasReply(rows)} events=${state.events.length}`,
        );
        // A new session's first reset may still be empty (the draft just became a session): wait for the test marker in the mirror before reading again.
        if (!state.readRows && hasMarker(rows)) {
          state.readRows = ctx.sessions.readRows({ sessionId, limit: 50 }).then(
            (result) =>
              ctx.log.info(
                `E2E_READS_READROWS session=${sessionId} rows=${result.rows.length} hasMore=${result.hasMore} marker=${hasMarker(result.rows)} epoch=${result.logEpoch ? "set" : "none"}`,
              ),
            (error) =>
              ctx.log.info(
                `E2E_READS_READROWS session=${sessionId} error=${error?.code ?? "unknown"}`,
              ),
          );
        }
        notify();
      },
      (error) => ctx.log.info(`E2E_READS_ROWS session=${sessionId} error=${error.code}`),
    );
    const conversationSub = ctx.sessions.onDidChangeConversation(
      { sessionId },
      (event) => {
        state.phase = event.phase;
        ctx.log.info(
          `E2E_READS_CONV session=${sessionId} phase=${event.phase} revision=${event.revision}`,
        );
        notify();
      },
      (error) => ctx.log.info(`E2E_READS_CONV session=${sessionId} error=${error.code}`),
    );
    state.dispose = () => {
      rowsSub.dispose();
      conversationSub.dispose();
    };
    watched = state;
    ctx.log.info(`E2E_READS_WATCH session=${sessionId} reason=${reason}`);
    notify();
  };

  /** Limit probe: 9 different sessions; the first 8 receive reset, the 9th ends with limit-exceeded. Then unsubscribe all. */
  const probeLimit = async (seeds) => {
    probing = true;
    const results = Array.from({ length: PROBE_COUNT }, () => null);
    const subscriptions = [];
    await new Promise((resolve) => {
      const settle = (index, result) => {
        if (results[index]) return;
        results[index] = result;
        if (results.every(Boolean)) resolve();
      };
      seeds.slice(0, PROBE_COUNT).forEach((seed, index) => {
        subscriptions.push(
          ctx.sessions.onDidChangeRows(
            { sessionId: seed.session.sessionId },
            (event) => settle(index, `event:${event.kind}`),
            (error) => settle(index, `error:${error.code}`),
          ),
        );
      });
    });
    ctx.log.info(`E2E_READS_LIMIT results=${results.join(",")}`);
    for (const subscription of subscriptions) subscription.dispose();
    await writeFile(probeFlag, "1");
    ctx.log.info("E2E_READS_LIMIT released");
    probing = false;
  };

  const onList = async (event) => {
    if (event.kind === "snapshot") {
      sessions.clear();
      for (const row of event.sessions) sessions.set(row.session.sessionId, row);
    } else {
      for (const row of event.upserted) sessions.set(row.session.sessionId, row);
      for (const ref of event.removed) sessions.delete(ref.sessionId);
    }
    const all = [...sessions.values()];
    const seeds = all
      .filter((row) => row.title.startsWith(SEED_PREFIX))
      .sort((a, b) => (a.session.sessionId < b.session.sessionId ? -1 : 1));
    ctx.log.info(
      `E2E_READS_LIST kind=${event.kind} rev=${event.rev} count=${all.length} seeds=${seeds.length} truncated=${event.kind === "snapshot" ? Boolean(event.truncated) : "n/a"}`,
    );
    if (probing) return;
    const probed = await access(probeFlag).then(
      () => true,
      () => false,
    );
    if (!probed && seeds.length >= PROBE_COUNT) {
      await probeLimit(seeds);
    }
    const live = all
      .filter((row) => !row.title.startsWith(SEED_PREFIX) && !row.archived)
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    const target = live.find((row) => row.title.startsWith(HISTORY_PREFIX)) ?? live[0];
    if (target) watch(target.session.sessionId, event.kind, target.title);
  };

  ctx.sessions.onDidChangeList(
    (event) => void onList(event),
    (error) => ctx.log.info(`E2E_READS_LIST error=${error.code}`),
  );

  ctx.views.register("rows", {
    entry: "./view.html",
    onDidOpen: (view) => {
      views.add(view);
      view.onDidClose(() => views.delete(view));
    },
    tools: {
      state: {
        description: "Read the mirrored rows of the watched session",
        inputSchema: { type: "object", properties: {} },
        run: async () => {
          const rows = watched ? [...watched.rows.values()] : [];
          return {
            sessionId: watched?.sessionId ?? null,
            phase: watched?.phase ?? null,
            events: watched?.events ?? [],
            rows: rows.map((row) => ({
              rowId: row.rowId,
              kind: row.kind,
              text: textOf(row).slice(0, 200),
            })),
          };
        },
      },
    },
    resources: {
      [stateUri]: {
        mimeType: "application/json",
        read: async () => JSON.stringify({ rows: watched?.rows.size ?? 0 }),
      },
    },
  });
}

export function deactivate() {}

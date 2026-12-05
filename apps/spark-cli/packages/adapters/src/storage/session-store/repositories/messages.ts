import type { DatabaseSync } from "node:sqlite";
import {
  assistantBlockParts,
  isAssistantBlockPart,
  sortByCompleteIndex,
  type ForkCommitBundle,
  type MessageId,
  type MessageInfo,
  type MessagePart,
  type MessageWithParts,
  type PartId,
  type SessionId,
  type SessionStorePort,
} from "@spark/contracts";
import { decodeMessageRow, decodePartRow, partCreatedAt } from "../codecs.js";
import { encodeJson } from "../json.js";
import type { MessageRow, PartRow } from "../rows.js";
import { touchSession } from "./sessions.js";

// Only fills back the old-version snapshot fields, and does not merge the whole JSON: a recursive merge would let an already cleared metadata/options linger.
function preserveLegacyMembers(table: "message" | "part", keys: readonly string[]): string {
  return keys.reduce(
    (sql, key) =>
      `(select case when json_type(${table}.data, '$.${key}') is not null
      then json_set(previous.data, '$.${key}', json_extract(${table}.data, '$.${key}')) else previous.data end
      from (select ${sql} as data) as previous)`,
    "excluded.data",
  );
}

const MESSAGE_DATA_UPDATE = preserveLegacyMembers("message", [
  "model",
  "providerID",
  "modelID",
  "variant",
]);
const PART_DATA_UPDATE = preserveLegacyMembers("part", ["fromModel", "toModel", "model"]);

// The sequence rule of on-conflict:
// Saving again in the same scope must keep the existing sequence as is, including NULL. coalesce(existing, excluded)
// would, on any re-save, reorder NULL history rows (left by a migration omission/old-version binary writes) to the tail (excluded=max+1),
// and the second save after an assistant completes is enough to trigger it, causing timeline drift; NULLs are uniformly repaired by the 0015 backfill.
// Only a cross-scope rebind (id conflict but different session/message, only in the import upsert scenario) takes the new scope tail of excluded.
// The internal repositories of DatabaseSync stay synchronous; an await inside a transaction would let writes of other sessions mix into the transaction of the same connection.
export function saveMessage(
  db: DatabaseSync,
  input: MessageInfo,
  copyFrom?: Parameters<SessionStorePort["saveMessage"]>[1],
): void {
  const { id, sessionID, ...data } = input;
  // The frozen old-version protocol mapper reads user.model unconditionally; missing the whole object would make even the body unable to open.
  // Only the required object is filled; the original model of an old row is still preserved by the conflict update/copy logic, and the new-version Reader does not use it.
  const storedData =
    input.role === "user"
      ? {
          ...data,
          model: input.modelSelection
            ? {
                providerID: input.modelSelection.providerId,
                modelID: input.modelSelection.modelId,
                ...(input.modelSelection.options?.reasoningLevel
                  ? { variant: input.modelSelection.options.reasoningLevel }
                  : {}),
              }
            : {},
        }
      : data;
  const timeCreated = input.time.created;
  const timeUpdated =
    input.role === "assistant" ? (input.time.completed ?? Date.now()) : timeCreated;

  db.prepare(
    `
      insert into message (id, session_id, time_created, time_updated, data, sequence)
      values (
        ?,
        ?,
        ?,
        ?,
        ?,
        (
          select coalesce(max(sequence), -1) + 1
          from message
          where session_id = ?
        )
      )
      on conflict(id) do update set
        session_id = excluded.session_id,
        time_updated = excluded.time_updated,
        -- 旧字段是回滚快照，不能因新版 Reader 隐藏了它们而在普通更新时丢掉。
        data = case when message.session_id = excluded.session_id then ${MESSAGE_DATA_UPDATE} else excluded.data end,
        sequence = case
          when message.session_id = excluded.session_id then message.sequence
          else excluded.sequence
        end
      `,
  ).run(
    id,
    sessionID,
    timeCreated,
    timeUpdated,
    encodeJson(copyLegacyMembers(db, "message", storedData, copyFrom)),
    sessionID,
  );
  touchSession(db, sessionID, timeUpdated);
}

export async function removeMessage(
  db: DatabaseSync,
  input: { sessionID: SessionId; messageID: MessageId },
): Promise<void> {
  db.prepare("delete from message where id = ? and session_id = ?").run(
    input.messageID,
    input.sessionID,
  );
}

export function savePart(
  db: DatabaseSync,
  input: MessagePart,
  copyFrom?: Parameters<SessionStorePort["savePart"]>[1],
): void {
  const { id, sessionID, messageID, ...data } = input;
  let storedData: Record<string, unknown> = data;
  if (input.type === "timeline" && input.timelineType === "model_change") {
    const { fromModel, toModel, ...part } = data as typeof input;
    // The frozen old-version Reader accesses toModel.providerID directly; only a minimal compatible write is done for this one required object.
    // The current Reader does not read it, and when the same old row is updated SQL keeps the original snapshot, with no continuous reverse sync.
    const oldToModel = toModel
      ? {
          providerID: toModel.providerId,
          modelID: toModel.modelId,
          ...(toModel.options?.reasoningLevel ? { variant: toModel.options.reasoningLevel } : {}),
          label: toModel.label,
        }
      : {};
    storedData = {
      ...part,
      toModel: oldToModel,
      fromModelSelection: fromModel,
      toModelSelection: toModel,
    };
  } else if (input.type === "subtask") {
    const { model, ...part } = data as typeof input;
    storedData = { ...part, modelSelection: model };
  }
  const now = Date.now();

  db.prepare(
    `
      insert into part (id, message_id, session_id, time_created, time_updated, data, sequence)
      values (
        ?,
        ?,
        ?,
        ?,
        ?,
        ?,
        (
          select coalesce(max(sequence), -1) + 1
          from part
          where message_id = ?
        )
      )
      on conflict(id) do update set
        message_id = excluded.message_id,
        session_id = excluded.session_id,
        time_updated = excluded.time_updated,
        data = case when part.message_id = excluded.message_id and part.session_id = excluded.session_id
          then ${PART_DATA_UPDATE} else excluded.data end,
        sequence = case
          when part.message_id = excluded.message_id and part.session_id = excluded.session_id
            then part.sequence
          else excluded.sequence
        end
      `,
  ).run(
    id,
    messageID,
    sessionID,
    partCreatedAt(input, now),
    now,
    encodeJson(copyLegacyMembers(db, "part", storedData, copyFrom)),
    messageID,
  );
  touchSession(db, sessionID, now);
}

function copyLegacyMembers(
  db: DatabaseSync,
  table: "message" | "part",
  data: Record<string, unknown>,
  source: Parameters<SessionStorePort["saveMessage"]>[1],
): Record<string, unknown> {
  if (!source) return data;
  // Copy carries only the storage snapshot; the runtime layer does not read the old fields, and cannot rebuild old values from the current selection either.
  const row = db
    .prepare(`SELECT data FROM ${table} WHERE id=? AND session_id=?`)
    .get(source.id, source.sessionID);
  if (!row) throw new Error(`Storage copy source missing: ${table}/${source.id}`);
  const original = JSON.parse(String(row.data)) as Record<string, unknown>;
  const result = { ...data };
  const keys =
    table === "message"
      ? ["model", "providerID", "modelID", "variant"]
      : ["fromModel", "toModel", "model"];
  for (const key of keys) if (Object.hasOwn(original, key)) result[key] = original[key];
  return result;
}

export async function removePart(
  db: DatabaseSync,
  input: {
    sessionID: SessionId;
    messageID: MessageId;
    partID: PartId;
  },
): Promise<void> {
  db.prepare("delete from part where id = ? and message_id = ? and session_id = ?").run(
    input.partID,
    input.messageID,
    input.sessionID,
  );
}

// The index eventually discards these bodies; trim in SQLite, to avoid first copying a whole tool output into the JS heap and then JSON.parse.
// input/metadata still take part in TodoWrite grouping and source judgment, and the final protocol trimming cannot be copied as is; json_replace does not fabricate missing fields.
const INDEX_PART_DATA = `case json_extract(data, '$.type')
  when 'reasoning' then case when json_type(data, '$.text') = 'text'
    then json_replace(data, '$.text', '') else data end
  when 'tool' then case json_extract(data, '$.state.status')
    when 'pending' then json_replace(data, '$.state.raw', '')
    when 'completed' then json_replace(data, '$.state.output', '')
    when 'error' then json_replace(data, '$.state.error', '')
    else data end
  else data end`;

export function messages(
  db: DatabaseSync,
  input: Parameters<SessionStorePort["messages"]>[0],
): MessageWithParts[] {
  const messageRows = db
    .prepare(
      `
      select * from message
      where session_id = ?
      order by sequence is null, sequence, time_created, rowid
      `,
    )
    .all(input.sessionID) as unknown as MessageRow[];

  const partRows = db
    .prepare(
      `
      select id, message_id, session_id, sequence, time_created, time_updated,
        ${input.contentProfile === "index" ? INDEX_PART_DATA : "data"} as data
      from part
      where session_id = ?
      order by message_id, sequence is null, sequence, time_created, id
      `,
    )
    .iterate(input.sessionID) as unknown as Iterable<PartRow>;
  const partsByMessage = new Map<string, MessagePart[]>();

  // A long session used to hold both the full raw JSON array and the decoded objects; consuming one by one keeps the return value/ordering unchanged and releases the intermediate rows.
  for (const row of partRows) {
    const part = decodePartRow(row);
    const list = partsByMessage.get(row.message_id) ?? [];
    list.push(part);
    partsByMessage.set(row.message_id, list);
  }

  return messageRows.map((row) => {
    const info = decodeMessageRow(row);
    return { info, parts: orderAssistantBlockParts(info, partsByMessage.get(row.id) ?? []) };
  });
}

export async function messageWithParts(
  db: DatabaseSync,
  input: { sessionID: SessionId; messageID: MessageId },
): Promise<MessageWithParts | null> {
  const messageRow = db
    .prepare("select * from message where id = ? and session_id = ?")
    .get(input.messageID, input.sessionID) as unknown as MessageRow | undefined;
  if (!messageRow) return null;

  const partRows = db
    .prepare(
      `
      select * from part
      where message_id = ? and session_id = ?
      order by sequence is null, sequence, time_created, id
      `,
    )
    .all(input.messageID, input.sessionID) as unknown as PartRow[];
  const info = decodeMessageRow(messageRow);
  return { info, parts: orderAssistantBlockParts(info, partRows.map(decodePartRow)) };
}

/**
 * The block parts of ordered assistant messages are stably sorted by blockIndex, so that consumers (V4 cold recovery, services, fork) get the stream order,
 * rather than the database write order (read-only tools write to the database mid-stream, and reasoning/text are written after the stream ends).
 * Reordering happens only among the positions occupied by block parts; other part positions such as step-start, step-finish, file and screenshots stay unchanged.
 * Old messages keep the physical order. See apps/spark-cli/docs/design/v2/model/assistant-block-order.md.
 */
function orderAssistantBlockParts(info: MessageInfo, parts: MessagePart[]): MessagePart[] {
  if (info.role !== "assistant") return parts;
  // Block parts are filtered only once, and the judgment and the sort share it; when a block lacks a legal ordinal (old messages, mixed messages) the physical order is kept.
  const blockParts = sortByCompleteIndex(assistantBlockParts(parts), (part) => part.blockIndex);
  if (!blockParts) return parts;
  let next = 0;
  return parts.map((part) => (isAssistantBlockPart(part) ? blockParts[next++]! : part));
}

const COPY_BATCH_SIZE = 128;
const JSON_EDIT_BATCH_SIZE = 128;

/** The body stays in SQLite; only the metadata that the existing fork rules need is handed to the synchronous planner.*/
export function forkSourceMetadata(db: DatabaseSync, sessionID: SessionId): MessageWithParts[] {
  const messages = db
    .prepare(`
    select id, session_id, json_remove(data, '$.summary.body', '$.summary.diffs', '$.system') as data
    from message where session_id = ?
    order by sequence is null, sequence, time_created, rowid
  `)
    .all(sessionID) as unknown as MessageRow[];
  // The selection judgment of the old-version hidden reminder still reads the text, and a truncated prefix must not change the existing semantics.
  const parts = db
    .prepare(`
    select p.id, p.message_id, p.session_id,
      case when json_type(p.data, '$.state.attachments') = 'array' then
        json_set(projected.data, '$.state.attachments', json((
          select json_group_array(json_remove(value, '$.url'))
          from json_each(p.data, '$.state.attachments')
        ))) else projected.data end as data
    from part p join (
      select p0.id, json_remove(case when json_extract(m0.data, '$.role') = 'user'
          and json_extract(m0.data, '$.semantics.kind') = 'system_reminder'
          and json_extract(m0.data, '$.semantics.uiVisibility') = 'hidden'
          then p0.data else json_remove(p0.data, '$.text') end,
        '$.url', '$.state.input', '$.state.output', '$.state.raw', '$.state.error',
        '$.prompt', '$.description', '$.files', '$.snapshot'
      ) as data from part p0 join message m0 on m0.id = p0.message_id and m0.session_id = p0.session_id where p0.session_id = ?
    ) projected on projected.id = p.id
    where p.session_id = ?
    order by p.message_id, p.sequence is null, p.sequence, p.time_created, p.id
  `)
    .all(sessionID, sessionID) as unknown as PartRow[];
  const partsByMessage = new Map<string, MessagePart[]>();
  for (const row of parts) {
    const part = decodePartRow(row);
    const list = partsByMessage.get(row.message_id) ?? [];
    list.push(part);
    partsByMessage.set(row.message_id, list);
  }
  return messages.map((row) => ({
    info: decodeMessageRow(row),
    parts: partsByMessage.get(row.id) ?? [],
  }));
}

type JsonObject = Record<string, unknown>;
interface Changes {
  remove: string[];
  set: string[];
  values: unknown[];
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Compares the before and after values of a clone of the same lightweight projection, and changes only real differences such as references/visibility. A merge-patch cannot be used:
// it would delete an explicit null, and a full JSON overwrite cannot be used either: that would lose the unread body and the old-version snapshot fields.
function diffJson(before: unknown, after: unknown, path: string, changes: Changes): void {
  if (before === after) return;
  if (isObject(before) && isObject(after)) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      diffJson(before[key], after[key], `${path}.${JSON.stringify(key)}`, changes);
    }
  } else if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
    // orderedMessageIds can contain a whole long conversation. A scalar array is rewritten as a whole, to avoid each ID taking up one
    // JSON function argument; attachment objects are still rewritten field by field, keeping the URL/body omitted in the projection.
    if (after.every((value) => value === null || typeof value !== "object")) {
      if (after.some((value, index) => value !== before[index])) {
        changes.set.push(path);
        changes.values.push(after);
      }
      return;
    }
    before.forEach((value, index) => diffJson(value, after[index], `${path}[${index}]`, changes));
  } else if (after === undefined) {
    changes.remove.push(path);
  } else {
    changes.set.push(path);
    changes.values.push(after);
  }
}

interface CopyRow {
  source: string;
  id: string;
  messageId?: string;
  created: number;
  updated: number;
  sequence: number;
  values: unknown[];
}
interface CopyGroup {
  changes: Changes;
  rows: CopyRow[];
}

function addCopy(
  groups: Map<string, CopyGroup>,
  before: object,
  after: object,
  row: Omit<CopyRow, "values">,
): void {
  const changes: Changes = { remove: [], set: [], values: [] };
  const dataOnly = (value: object) => {
    const { id: _id, sessionID: _sessionID, messageID: _messageID, ...data } = value as JsonObject;
    return data;
  };
  diffJson(dataOnly(before), dataOnly(after), "$", changes);
  const key = JSON.stringify([changes.remove, changes.set]);
  const group = groups.get(key) ?? { changes, rows: [] };
  group.rows.push({ ...row, values: changes.values });
  groups.set(key, group);
}

function insertCopies(
  db: DatabaseSync,
  table: "message" | "part",
  groups: Map<string, CopyGroup>,
  parent: SessionId,
  child: SessionId,
): void {
  for (const { changes, rows } of groups.values()) {
    let data = "source.data";
    for (let offset = 0; offset < changes.remove.length; offset += JSON_EDIT_BATCH_SIZE) {
      data = `json_remove(${data}, ${changes.remove
        .slice(offset, offset + JSON_EDIT_BATCH_SIZE)
        .map(() => "?")
        .join(",")})`;
    }
    for (let offset = 0; offset < changes.set.length; offset += JSON_EDIT_BATCH_SIZE) {
      data = `json_set(${data}, ${changes.set
        .slice(offset, offset + JSON_EDIT_BATCH_SIZE)
        .map((_, index) => `?, json(plan.value -> '$.values[${offset + index}]')`)
        .join(",")})`;
    }
    // An ordinary JOIN would be arranged by SQLite with source on the outside, rescanning the whole parent session for every batch and degrading to quadratic.
    // CROSS JOIN pins the plan on the outside, and each copy item is looked up only once by the source record primary key.
    const statement = db.prepare(`
      insert into ${table} (id, session_id, ${table === "part" ? "message_id," : ""} time_created, time_updated, sequence, data)
      select json_extract(plan.value, '$.id'), ?, ${table === "part" ? "json_extract(plan.value, '$.messageId')," : ""}
        json_extract(plan.value, '$.created'), json_extract(plan.value, '$.updated'), json_extract(plan.value, '$.sequence'), ${data}
      from json_each(?) plan cross join ${table} source on source.id = json_extract(plan.value, '$.source')
      where source.session_id = ?
    `);
    for (let index = 0; index < rows.length; index += COPY_BATCH_SIZE) {
      const batch = rows.slice(index, index + COPY_BATCH_SIZE);
      const result = statement.run(
        child,
        ...changes.remove,
        ...changes.set,
        JSON.stringify(batch),
        parent,
      );
      if (Number(result.changes) !== batch.length) throw new Error("Fork copy source missing");
    }
  }
}

/** The caller holds BEGIN IMMEDIATE; a strict INSERT prevents an ID conflict from rebinding other sessions' records to the child.*/
export function copyForkMessages(
  db: DatabaseSync,
  bundle: ForkCommitBundle,
  source: MessageWithParts[],
): void {
  const sources = new Map(source.map((message) => [String(message.info.id), message]));
  const messageGroups = new Map<string, CopyGroup>();
  const partGroups = new Map<string, CopyGroup>();
  const fresh: { message: MessageWithParts; sequence: number }[] = [];
  const now = Date.now();
  bundle.messages.forEach((message, sequence) => {
    const sourceId = bundle.copySources?.messages[message.info.id];
    if (!sourceId) {
      fresh.push({ message, sequence });
      return;
    }
    const original = sources.get(sourceId);
    if (!original) throw new Error("Fork message copy source is not parent-local");
    addCopy(messageGroups, original.info, message.info, {
      source: sourceId,
      id: message.info.id,
      sequence,
      created: message.info.time.created,
      updated:
        message.info.role === "assistant"
          ? (message.info.time.completed ?? now)
          : message.info.time.created,
    });
    const originalParts = new Map(original.parts.map((part) => [String(part.id), part]));
    message.parts.forEach((part, partSequence) => {
      const partSourceId = bundle.copySources?.parts[part.id];
      const originalPart = partSourceId && originalParts.get(partSourceId);
      if (!originalPart) throw new Error("Fork part copy source is not message-local");
      addCopy(partGroups, originalPart, part, {
        source: partSourceId,
        id: part.id,
        messageId: part.messageID,
        sequence: partSequence,
        created: partCreatedAt(part, now),
        updated: now,
      });
    });
  });
  insertCopies(db, "message", messageGroups, bundle.child.parentID!, bundle.child.id);
  insertCopies(db, "part", partGroups, bundle.child.parentID!, bundle.child.id);
  for (const { message, sequence } of fresh) {
    // A newly created boundary hint has no copy source; the bundle order is kept explicitly, and does not depend on the execution order of the grouped INSERT.
    if (db.prepare("select 1 from message where id = ?").get(message.info.id)) {
      throw new Error("Fork new message ID already exists");
    }
    saveMessage(db, message.info);
    db.prepare("update message set sequence = ? where id = ?").run(sequence, message.info.id);
    for (const part of message.parts) {
      if (db.prepare("select 1 from part where id = ?").get(part.id)) {
        throw new Error("Fork new part ID already exists");
      }
      savePart(db, part);
    }
  }
}

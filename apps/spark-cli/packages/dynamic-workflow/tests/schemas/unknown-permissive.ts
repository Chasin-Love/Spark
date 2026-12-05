// unknown -> permissive empty schema; mixed with concrete fields it admits only unknown.
interface Payload {
  id: string;
  data: unknown;
  meta: Record<string, unknown>;
}

const g = agent("g");
const payload = await g.ask<Payload>("emit a payload");
const raw = await g.ask<unknown>("emit anything");
log(JSON.stringify(payload) + String(raw));

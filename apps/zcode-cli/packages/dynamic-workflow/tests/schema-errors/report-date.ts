// The argument of report(item) goes through the same serializability check as an ask<T> result: Date is a host object, not plain data.
// A reported item and an artifact cross the journal and protocol boundary for exactly the same reason.
const g = agent("g");
const out = await g.ask<string>("go");
report(new Date(out)); // error

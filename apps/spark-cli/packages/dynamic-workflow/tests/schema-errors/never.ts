// never cannot be expressed as any value - rejected (the top-level type argument is never itself).
const g = agent("g");
const v = await g.ask<never>("go"); // error
log(String(v));

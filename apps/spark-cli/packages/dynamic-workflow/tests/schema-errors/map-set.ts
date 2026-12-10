// Map / Set are not JSON-serializable - rejected. Two independent asks each report one.
interface WithMap {
  index: Map<string, number>;
}
interface WithSet {
  seen: Set<string>;
}

const g = agent("g");
const a = await g.ask<WithMap>("map"); // error
const b = await g.ask<WithSet>("set"); // error
log(JSON.stringify(a) + JSON.stringify(b));

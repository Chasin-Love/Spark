// An undefined member in a non-optional position - rejected (optionality should be expressed with `?`, not `| undefined`).
interface R {
  value: string | undefined;
}

const g = agent("g");
const v = await g.ask<R>("go"); // error
log(JSON.stringify(v));

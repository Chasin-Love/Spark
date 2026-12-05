// any is almost always a mistake - rejected, pushing toward unknown or a concrete interface.
interface WithAny {
  blob: any;
}

const g = agent("g");
const v = await g.ask<WithAny>("go"); // error
log(JSON.stringify(v));

// A function value is not JSON-serializable - report rejects it at the call site.
// This entry is also the proof of report-site location: the diagnostic lands on the report call, nowhere else.
const compute = (n: number): number => n * 2;
report(compute); // error
report({ ok: true, count: 2 });

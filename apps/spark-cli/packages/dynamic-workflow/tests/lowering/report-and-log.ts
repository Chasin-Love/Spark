// report vs log each in its own place in the same lowered product: report has a site (__host.report(siteId, item)),
// log has none (__host.log(msg)). This is the same judgment as the git.log / top-level log pair - identity by declaration,
// not by spelling; the only difference is that report is a **top-level containerless** site-producing function.
interface Finding {
  path: string;
  note: string;
}

const scout = agent("scout");
log("scanning");
const paths = await files.glob("src/**/*.ts");
report({ phase: "scanned", total: paths.length });

const findings: Finding[] = [];
for (const path of paths) {
  const note = await scout.ask<string>(`review ${path}`);
  report({ path, note });
  findings.push({ path, note });
}

log("done");
report({ phase: "done", total: findings.length });
return findings;

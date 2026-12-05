/**
 * User-facing artifacts (docs/dynamic-workflow/authoring.md) cross the whole pipeline: real script -> lowering -> sandbox
 * child process -> NDJSON wire protocol -> engine core -> driver. What this file pins is the **wire-protocol leg**: which channel each
 * family member takes, whether tags can cross the boundary, and whether a rejection can be caught by the script.
 *
 * Warning on terminology: artifact here is the user-facing artifact; `settlement.artifact` is the script’s top-level return value - two meanings
 * of one word in the same file, exactly why the spec’s "terminology" table exists.
 */

import { describe, expect, it } from "vitest";
import { WorkflowError, type ArtifactVersionRecord } from "@spark/dynamic-workflow";
import { runScript } from "./helpers.js";

const RUN = "run";
const CHART = '{ x: { field: "round" }, y: { field: "ms" } }';

describe("e2e — 预置产物与打标签的 report", () => {
  it("声明经事件通道先行到达，随后每条标签 report 都落到那个 id 上", async () => {
    const script = [
      `artifact.chart("perf", ${CHART});`,
      "for (const round of [1, 2, 3]) {",
      "  report({ round, ms: round * 10 }, \"perf\");",
      "}",
      "return { rounds: 3 };",
    ].join("\n");

    const { settlement, journal, driver } = await runScript(script);
    expect(settlement.status).toBe("completed");

    // The declaration lands one artifact node row, carrying artifact_id and spec.
    const declaration = journal.getNode(RUN, "artifact#1", 1);
    expect(declaration?.kind).toBe("artifact");
    expect(declaration?.artifactId).toBe("perf");
    expect((declaration?.result as ArtifactVersionRecord | undefined)?.kind).toBe("chart");

    // All three report rows carry the same artifact_id - the landing point of "board = projection of the journal".
    const reports = journal
      .listNodes(RUN, { kinds: "all", withResult: true })
      .filter((node) => node.kind === "report");
    expect(reports.map((node) => node.artifactId)).toEqual(["perf", "perf", "perf"]);
    expect(driver.eventsOfType("report").map((event) => event.artifactId)).toEqual([
      "perf",
      "perf",
      "perf",
    ]);

    // Event order: artifact-published must precede the first report (same FIFO event channel).
    const types = driver.events.map((event) => event.type);
    expect(types.indexOf("artifact-published")).toBeLessThan(types.indexOf("report"));
  });

  it("同一份 spec 重复声明是幂等 no-op，run 照常完成", async () => {
    const script = [
      `artifact.chart("perf", ${CHART});`,
      `artifact.chart("perf", ${CHART});`,
      "return 1;",
    ].join("\n");
    const { settlement, driver, journal } = await runScript(script);
    expect(settlement.status).toBe("completed");
    expect(driver.eventsOfType("artifact-published")).toHaveLength(1);
    expect(
      journal
        .listNodes(RUN, { kinds: "all", withResult: true })
        .filter((node) => node.kind === "artifact"),
    ).toHaveLength(1);
  });

  it("标签指向未声明的 id 让整个 run 失败（void 返回没有拒绝通道）", async () => {
    const { settlement } = await runScript(`report({ a: 1 }, "perf");\nreturn 1;`);
    expect(settlement.status).toBe("errored");
    if (settlement.status !== "errored") return;
    expect(settlement.error.code).toBe("ArtifactUndeclared");
  });
});

describe("e2e — 内容产物", () => {
  it("经 request/response 过界，实参按位置透传，ref 回到脚本", async () => {
    const script = [
      'const ref = await artifact.file("book", "out/book.pdf", { title: "Book" });',
      'const notes = await artifact.markdown("notes", "# hi");',
      "return { id: ref.id, version: ref.version, notes: notes.id };",
    ].join("\n");

    const { settlement, driver, journal } = await runScript(script);
    expect(settlement).toEqual({
      status: "completed",
      artifact: { id: "book", version: 1, notes: "notes" },
    });

    expect(driver.artifactPublishes.map((r) => [r.op, r.id, r.version, r.path, r.content])).toEqual([
      ["file", "book", 1, "out/book.pdf", undefined],
      ["markdown", "notes", 1, undefined, "# hi"],
    ]);
    expect(driver.artifactPublishes[0]?.opts).toEqual({ title: "Book" });
    expect(journal.getNode(RUN, "artifact#1", 1)?.status).toBe("completed");
    expect(driver.eventsOfType("artifact-published").map((e) => e.artifact.id)).toEqual([
      "book",
      "notes",
    ]);
  });

  it("同 id 再发布是新版本", async () => {
    const script = [
      'const a = await artifact.markdown("notes", "one");',
      'const b = await artifact.markdown("notes", "two");',
      "return [a.version, b.version];",
    ].join("\n");
    const { settlement } = await runScript(script);
    expect(settlement).toEqual({ status: "completed", artifact: [1, 2] });
  });

  it("driver 的拒绝以结构化错误过界，脚本能 catch 并继续", async () => {
    const script = [
      "let code = \"none\";",
      "try {",
      '  await artifact.file("book", "out/missing.pdf");',
      "} catch (e) {",
      "  code = (e as { code?: string }).code ?? \"no-code\";",
      "}",
      "return code;",
    ].join("\n");

    const { settlement, journal, driver } = await runScript(script, {
      artifacts: () => {
        throw new WorkflowError("ArtifactSourceMissing", "out/missing.pdf 不存在");
      },
    });
    // The gating idiom works: the script gets the structured code and the run completes normally.
    expect(settlement).toEqual({ status: "completed", artifact: "ArtifactSourceMissing" });
    expect(journal.getNode(RUN, "artifact#1", 1)?.status).toBe("failed");
    expect(journal.getNode(RUN, "artifact#1", 1)?.error?.code).toBe("ArtifactSourceMissing");
    // Failure goes through artifact-failed, not disguised as a node settlement (the artifact site has no node in the graph).
    expect(driver.eventsOfType("artifact-failed").map((e) => [e.id, e.op, e.error.code])).toEqual([
      ["book", "file", "ArtifactSourceMissing"],
    ]);
    expect(driver.eventsOfType("node-settled")).toEqual([]);
  });

  it("与 ask 混跑：子代理写出的路径由脚本交出去", async () => {
    const script = [
      'const writer = agent("writer");',
      'const path = await writer.ask("write the book");',
      'const ref = await artifact.file("book", path, { title: "Book" });',
      "return ref.version;",
    ].join("\n");

    const { settlement, driver } = await runScript(script, {
      asks: { "ask#1": () => ({ type: "text", finalText: "out/book.pdf" }) },
    });
    expect(settlement).toEqual({ status: "completed", artifact: 1 });
    expect(driver.artifactPublishes[0]?.path).toBe("out/book.pdf");
  });
});

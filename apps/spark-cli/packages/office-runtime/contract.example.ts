/**
 * Standard usage examples of office-runtime: the panel config the PDF plugin declares in package.json, and the artifacts that can be relied on after the build.
 */
import { OFFICE_RUNTIME_OUTPUTS, type OfficeRuntimeContract } from "./contract.ts";

export function examplePdfPlugin(): OfficeRuntimeContract {
  return {
    config: { title: { en: "PDF", "zh-CN": "PDF" }, kinds: ["pdf"] },
    outputs: OFFICE_RUNTIME_OUTPUTS,
  };
}

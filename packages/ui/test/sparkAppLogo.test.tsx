import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sparkLogoUrl from "../src/assets/spark/spark-logo.png";
import zaiLogoUrl from "../src/assets/provider-icons/logo-zai.svg";
import { SparkAppLogo } from "../src/components/mobile-ui/SparkAppLogo.js";

describe("app logo is the Spark logo, not the Z.ai mark", () => {
  it("SparkAppLogo renders the Spark logo image (real render)", () => {
    const html = renderToStaticMarkup(createElement(SparkAppLogo, { className: "size-10" }));
    expect(html).toContain(`src="${sparkLogoUrl}"`);
    expect(html).not.toContain(zaiLogoUrl);
  });
  it("App.tsx no longer imports the Z.ai logo (weaker, source text)", () => {
    const src = readFileSync(resolve(import.meta.dirname, "../src/App.tsx"), "utf8");
    expect(src).not.toContain("logo-zai.svg");
    expect(src).toContain("assets/spark/spark-logo.png");
  });
});

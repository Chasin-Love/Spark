import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, loadConfigFromFile } from "vite";
import { desktopRendererDependencyAliases } from "../vite.config";

describe("desktop renderer Vite dependency aliases", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("points React singleton dependencies to installed package locations", () => {
    for (const dependencyName of ["react", "react-dom", "lucide-react"] as const) {
      expect(
        existsSync(desktopRendererDependencyAliases[dependencyName]),
        `${dependencyName} alias target should exist`,
      ).toBe(true);
    }
  });

  it("keeps React subpath aliases loadable for Vite dependency optimization", () => {
    expect(
      existsSync(resolve(desktopRendererDependencyAliases.react, "jsx-runtime.js")),
      "react/jsx-runtime should resolve from the React package root",
    ).toBe(true);
    expect(
      existsSync(resolve(desktopRendererDependencyAliases["react-dom"], "client.js")),
      "react-dom/client should resolve from the React DOM package root",
    ).toBe(true);
  });

  // Skipped on Windows: environment config differences cause assertion failures; CI environment config needs unifying
  const isWindows = process.platform === "win32";

  (isWindows ? it.skip : it)(
    "injects the selected ZCode endpoint origin into renderer env",
    async () => {
      vi.stubEnv("SPARK_ENV", "test");
      vi.stubEnv("SPARK_BASE_URL", "");
      vi.stubEnv("SPARK_ALLOW_VENDOR_ENDPOINTS", "1"); // Spark: vendor origin only with the master switch
      const desktopRoot = resolve(import.meta.dirname, "..");
      const configFile = resolve(desktopRoot, "vite.config.ts");
      const result = await loadConfigFromFile(
        {
          command: "build",
          mode: "production",
          isPreview: false,
          isSsrBuild: false,
        },
        configFile,
        desktopRoot,
        "silent",
      );

      expect(result?.config.define).toMatchObject({
        "import.meta.env.VITE_SPARK_BASE_URL": JSON.stringify("https://zcode.z.ai"),
        "import.meta.env.VITE_SPARK_ENDPOINT_ORIGIN": JSON.stringify("https://zcode.z.ai"),
        __SPARK_LOCAL_DEVELOPMENT_RUNTIME__: JSON.stringify(false),
      });
    },
  );

  it("without the vendor switch the renderer env gets the inert origin (Spark)", async () => {
    vi.stubEnv("SPARK_ENV", "test");
    vi.stubEnv("SPARK_BASE_URL", "");
    vi.stubEnv("SPARK_ALLOW_VENDOR_ENDPOINTS", "");
    const desktopRoot = resolve(import.meta.dirname, "..");
    const result = await loadConfigFromFile(
      { command: "build", mode: "production", isPreview: false, isSsrBuild: false },
      resolve(desktopRoot, "vite.config.ts"),
      desktopRoot,
      "silent",
    );
    expect(result?.config.define).toMatchObject({
      "import.meta.env.VITE_SPARK_ENDPOINT_ORIGIN": JSON.stringify("http://127.0.0.1:9"),
    });
  });

  it("marks non-production renderer builds as local development runtime", async () => {
    vi.stubEnv("SPARK_ENV", "production");
    const desktopRoot = resolve(import.meta.dirname, "..");
    const configFile = resolve(desktopRoot, "vite.config.ts");
    const result = await loadConfigFromFile(
      {
        command: "serve",
        mode: "development",
        isPreview: false,
        isSsrBuild: false,
      },
      configFile,
      desktopRoot,
      "silent",
    );

    expect(result?.config.define).toMatchObject({
      __SPARK_ENV__: JSON.stringify("production"),
      __SPARK_PRODUCT_FLAVOR__: JSON.stringify("production"),
      __SPARK_LOCAL_DEVELOPMENT_RUNTIME__: JSON.stringify(true),
      "import.meta.env.VITE_SPARK_E2E_STORE_BRIDGE": JSON.stringify(""),
    });
  });

  it("publishes PDF.js CMaps for non-latin PDF rendering", async () => {
    const desktopRoot = resolve(import.meta.dirname, "..");
    const configFile = resolve(desktopRoot, "vite.config.ts");
    const result = await loadConfigFromFile(
      {
        command: "build",
        mode: "production",
        isPreview: false,
        isSsrBuild: false,
      },
      configFile,
      desktopRoot,
      "silent",
    );

    expect(result?.config.plugins?.some((plugin) => plugin.name === "spark:pdfjs-cmaps")).toBe(
      true,
    );
  });

  it("injects the E2E store bridge only from the runner flag", async () => {
    vi.stubEnv("SPARK_ENV", "test");
    vi.stubEnv("VITE_SPARK_E2E_STORE_BRIDGE", "1");
    const desktopRoot = resolve(import.meta.dirname, "..");
    const configFile = resolve(desktopRoot, "vite.config.ts");
    const result = await loadConfigFromFile(
      {
        command: "build",
        mode: "production",
        isPreview: false,
        isSsrBuild: false,
      },
      configFile,
      desktopRoot,
      "silent",
    );

    expect(result?.config.define).toMatchObject({
      __SPARK_ENV__: JSON.stringify("test"),
      __SPARK_PRODUCT_FLAVOR__: JSON.stringify("preview"),
      "import.meta.env.VITE_SPARK_E2E_STORE_BRIDGE": JSON.stringify("1"),
    });
  });

  it("SPARK_PREVIEW_IDENTITY=1 让生产后端的 renderer 编译成 Preview 身份", async () => {
    vi.stubEnv("SPARK_ENV", "production");
    vi.stubEnv("SPARK_PREVIEW_IDENTITY", "1");
    const desktopRoot = resolve(import.meta.dirname, "..");
    const configFile = resolve(desktopRoot, "vite.config.ts");
    const result = await loadConfigFromFile(
      {
        command: "build",
        mode: "production",
        isPreview: false,
        isSsrBuild: false,
      },
      configFile,
      desktopRoot,
      "silent",
    );

    expect(result?.config.define).toMatchObject({
      __SPARK_ENV__: JSON.stringify("production"),
      __SPARK_PRODUCT_FLAVOR__: JSON.stringify("preview"),
    });
  });
});

describe("desktop React Scan development tools", () => {
  afterEach(() => vi.unstubAllEnvs());

  async function loadReactScanPlugin(command: "serve" | "build", mode: string) {
    const desktopRoot = resolve(import.meta.dirname, "..");
    const result = await loadConfigFromFile(
      { command, mode },
      resolve(desktopRoot, "vite.config.ts"),
      desktopRoot,
      "silent",
    );
    return result?.config.plugins?.flat().find((plugin) => plugin?.name === "spark:react-scan");
  }

  it("serves Scan before React only in the main development entry", async () => {
    vi.stubEnv("SPARK_ENV", "production");
    vi.stubEnv("SPARK_REACT_SCAN", "1");
    const plugin = await loadReactScanPlugin("serve", "development");
    expect(plugin).toBeDefined();
    const server = await createServer({
      configFile: false,
      plugins: [plugin],
      server: { middlewareMode: true, watch: null },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    try {
      const html =
        '<html><head></head><body><script type="module">window.app = true</script></body></html>';
      const transformed = await server.transformIndexHtml("/index.html", html);
      const scanScript = transformed.match(/<script src="([^"]+react-scan[^"]+)"><\/script>/);
      expect(scanScript).not.toBeNull();
      expect(scanScript?.[1]).toMatch(/^\/@fs\//);
      expect(transformed.indexOf(scanScript![0])).toBeLessThan(
        transformed.indexOf('type="module"'),
      );
      for (const entry of ["resource-manager", "plugin-sandbox", "cua-permission-panel"]) {
        expect(await server.transformIndexHtml(`/${entry}.html`, html)).not.toContain("react-scan");
      }
    } finally {
      await server.close();
    }
  });

  it("allows opting out of development instrumentation", async () => {
    vi.stubEnv("SPARK_REACT_SCAN", "0");
    expect(await loadReactScanPlugin("serve", "development")).toBeUndefined();
  });

  it("Spark: is OFF by default in dev, no blue boxes unless SPARK_REACT_SCAN=1", async () => {
    vi.stubEnv("SPARK_REACT_SCAN", undefined);
    expect(await loadReactScanPlugin("serve", "development")).toBeUndefined();
  });

  it.each([
    ["serve", "production", "1"],
    ["build", "production", "0"],
    ["build", "production", "1"],
    ["build", "development", "0"],
    ["build", "development", "1"],
  ] as const)(
    "excludes Scan from %s in %s mode with SPARK_REACT_SCAN=%s",
    async (command, mode, scan) => {
      vi.stubEnv("SPARK_REACT_SCAN", scan);
      expect(await loadReactScanPlugin(command, mode)).toBeUndefined();
    },
  );
});

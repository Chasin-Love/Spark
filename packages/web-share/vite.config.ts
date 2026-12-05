import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import {
  resolveBigModelApiOrigin,
  resolveRuntimeSparkEndpointOrigin,
  resolveZaiOAuthClientId,
  resolveZaiOAuthOrigin,
} from "../shared/src/zcodeEndpoint.js";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");
const { version } = JSON.parse(readFileSync(resolve(REPO_ROOT, "package.json"), "utf8"));

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, REPO_ROOT, ""), ...process.env };
  const zcodeEnv = env.SPARK_ENV?.trim().toLowerCase() === "production" ? "production" : "test";
  const endpointEnv = { ...env, SPARK_ENV: zcodeEnv };
  const endpointOrigin = resolveRuntimeSparkEndpointOrigin(endpointEnv);
  const oauthOrigin = resolveZaiOAuthOrigin(endpointEnv);
  const oauthClientId = resolveZaiOAuthClientId(endpointEnv);
  // The BigModel authorization entry must follow SPARK_ENV, or the test environment would carry test accounts to the production authorization page.
  const bigmodelOAuthOrigin = resolveBigModelApiOrigin(endpointEnv);

  return {
    root: resolve(HERE),
    base: "/cn/share/",
    // Share reuses Web's material-icons assets without copying the full Web source/dependencies.
    // This way dev:web-share and the Docker production build read icons from the same public assets.
    publicDir: resolve(REPO_ROOT, "packages/web/public"),
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: [
        { find: "@", replacement: resolve(REPO_ROOT, "packages/ui/src") },
        // Docker installs dependencies for web-share only; the reused Web/UI source files find no sibling dependency links.
        // The root entry must match exactly, or shared/mcp-apps and similar subpaths get rewritten to index.ts/mcp-apps.
        {
          find: /^@zcode\/shared$/,
          replacement: resolve(REPO_ROOT, "packages/shared/src/index.ts"),
        },
        // Bugfix: message.tsx's file-link menu statically references useWorkspaceServices / file-menu, whose value imports pull in
        // @spark/rpc, so the share read-only timeline ended up carrying rpc; the image doesn't install it and the Docker build failed to resolve. rpc has no third-party dependencies,
        // and the share page without services never reaches that branch, so point it at the source directly (the Dockerfile copies rpc/src alongside).
        {
          find: /^@zcode\/rpc$/,
          replacement: resolve(REPO_ROOT, "packages/rpc/src/index.ts"),
        },
        // Bugfix: shared/app-control's value import pulls in session-control contracts; the image only copies that package's source (its only third-party dependency, zod, is already installed by
        // shared), and without a registered alias the Docker build failed to resolve.
        {
          find: /^@zcode\/session-control\/contracts$/,
          replacement: resolve(REPO_ROOT, "packages/session-control/src/contract.ts"),
        },
        // The Share image does not install @spark/ui (it would pull in the services closure), so subpath imports must point at source explicitly.
        {
          find: "@spark/ui/useTheme",
          replacement: resolve(REPO_ROOT, "packages/ui/src/useTheme.ts"),
        },
        // The read-only timeline's protocol subpath is also the admission declaration guarded by shareBuildBoundary.
        {
          find: "@spark/shared/zcode-protocol-v4",
          replacement: resolve(REPO_ROOT, "packages/shared/src/zcode-protocol-v4/index.ts"),
        },
        // Bugfix: after test-ids switched to subpath-only imports, share-closure files like reasoning.tsx and ToolSummaryRow.tsx
        // reference it; the image has no dependency link for packages/ui, so without a registered alias the Docker build failed to resolve.
        {
          find: "@spark/shared/test-ids",
          replacement: resolve(REPO_ROOT, "packages/shared/src/test-ids.ts"),
        },
        // Base controls reused by the share management page; depend only on radix-ui / cva / lucide, all inside the share-ui dependency closure.
        {
          find: "@spark/ui/button",
          replacement: resolve(REPO_ROOT, "packages/ui/src/components/ui/button.tsx"),
        },
        {
          find: "@spark/ui/dropdown-menu",
          replacement: resolve(REPO_ROOT, "packages/ui/src/components/ui/dropdown-menu.tsx"),
        },
        {
          find: "@spark/ui/alert-dialog",
          replacement: resolve(REPO_ROOT, "packages/ui/src/components/ui/alert-dialog.tsx"),
        },
        {
          find: "@spark/ui/conversation-share-readonly",
          replacement: resolve(REPO_ROOT, "packages/share-ui/src/index.ts"),
        },
        // The login card needs provider icons; depends only on shared/lucide/cn, pulling in no services/rpc.
        {
          find: "@spark/ui/oauth-provider-icon",
          replacement: resolve(REPO_ROOT, "packages/ui/src/lib/oauthProviderIcon.tsx"),
        },
      ],
    },
    define: {
      __ZCODE_VERSION__: JSON.stringify(version),
      __ZCODE_COMMIT__: JSON.stringify(env.SPARK_COMMIT || "unknown"),
      __ZCODE_ENV__: JSON.stringify(zcodeEnv),
      "import.meta.env.VITE_ZCODE_BASE_URL": JSON.stringify(endpointOrigin),
      "import.meta.env.VITE_ZCODE_ENDPOINT_ORIGIN": JSON.stringify(endpointOrigin),
      "import.meta.env.VITE_ZAI_OAUTH_CLIENT_ID": JSON.stringify(oauthClientId),
      "import.meta.env.VITE_ZAI_OAUTH_ORIGIN": JSON.stringify(oauthOrigin),
      "import.meta.env.VITE_BIGMODEL_OAUTH_ORIGIN": JSON.stringify(bigmodelOAuthOrigin),
    },
    build: {
      outDir: resolve(REPO_ROOT, "packages/web-share/dist"),
      emptyOutDir: true,
      sourcemap: mode === "production" ? "hidden" : true,
    },
  };
});

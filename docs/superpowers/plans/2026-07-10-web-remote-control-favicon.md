# Web Remote Control Favicon Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the same Spark icon as the desktop App on the Web Remote Control tab in phone and desktop browsers.

**Architecture:** Copy the desktop's existing multi-size ICO as-is into the Web Vite `public` directory, keeping the traditional `/favicon.ico` compatibility path; also embed the existing App 32x32 PNG data URL favicon in the HTML entry, so the browser gets the tab icon while parsing the entry HTML. Regression tests constrain the HTML metadata, the PNG data URL source and the binary equality of both ends' icons, and the build verification covers data URL stability under a non-root deployment prefix.

**Tech Stack:** Vite 8、HTML、Vitest 4、Node.js 24

## Global Constraints

- Directly reuse `packages/desktop/build/icon.ico`, with no redesign of brand assets.
- No PWA manifest, Apple Touch Icon or Android home-screen icon is added.
- No change to the page title, splash screen, theme or other UI.
- No change to the desktop continuous path, the phone replayable path or any remote-control business state.
- Use plain files instead of symlinks, keeping Windows, macOS and Linux compatibility.
- Web Remote Control must stay compatible with the `/remote/`, `/remote/v3/` and `/remote/__test__/` deployment prefixes.

---

### Task 1: Add and verify the Web favicon

**Files:**
- Modify: `packages/web/test/webRemoteControlBootstrapShell.test.ts`
- Create: `packages/web/public/favicon.ico`
- Modify: `packages/web/index.html`
- Modify: `docs/superpowers/specs/2026-07-10-web-remote-control-favicon-design.md`

**Interfaces:**
- Consumes: the `public/logo/icons/32x32.png` small App icon and the `packages/desktop/build/icon.ico` brand asset.
- Produces: base-independent `<link rel="icon" type="image/png" href="data:image/png;base64,..." sizes="32x32">` metadata, plus the traditional `favicon.ico` static file that lands in `dist` after the build.

- [x] **Step 1: Write the failing regression test**

Add a binary-read helper and a test in `packages/web/test/webRemoteControlBootstrapShell.test.ts`:

```ts
function readWorkspaceFile(path: string): Buffer {
  return readFileSync(resolve(process.cwd(), path));
}

function readWorkspaceFileDataUrl(path: string, mimeType: string): string {
  return `data:${mimeType};base64,${readWorkspaceFile(path).toString("base64")}`;
}

it("内嵌与桌面 App 同源的浏览器标签图标", () => {
  const html = readWebIndexHtml();

  expect(html).toContain(
    `<link rel="icon" type="image/png" href="${readWorkspaceFileDataUrl(
      "public/logo/icons/32x32.png",
      "image/png",
    )}" sizes="32x32" />`,
  );
  expect(readWorkspaceFile("packages/web/public/favicon.ico")).toEqual(
    readWorkspaceFile("packages/desktop/build/icon.ico"),
  );
  expect(readWorkspaceFile("public/logo/icons/icon.ico")).toEqual(
    readWorkspaceFile("packages/desktop/build/icon.ico"),
  );
});
```

- [x] **Step 2: Run the test and confirm it fails as expected**

Run: `pnpm exec vitest run packages/web/test/webRemoteControlBootstrapShell.test.ts`

Expected: FAIL; the failure reason is that the HTML has not yet embedded the App 32x32 PNG data URL favicon.

- [x] **Step 3: Add the minimal implementation**

After the viewport metadata in `packages/web/index.html`, add the data URL favicon generated from `public/logo/icons/32x32.png`:

```html
<link rel="icon" type="image/png" href="data:image/png;base64,..." sizes="32x32" />
```

Keep copying `packages/desktop/build/icon.ico` as-is to `packages/web/public/favicon.ico`, preserving the traditional favicon path compatibility. Using a file copy command does not rewrite the binary content:

```bash
cp packages/desktop/build/icon.ico packages/web/public/favicon.ico
```

- [x] **Step 4: Run the targeted test and confirm it passes**

Run: `pnpm exec vitest run packages/web/test/webRemoteControlBootstrapShell.test.ts`

Expected: PASS，2 tests passed。

- [x] **Step 5: Verify the non-root deployment path build result**

Run: `pnpm run build:web-remote-control:test`

Expected: exit 0; `packages/web/dist/index.html` keeps the `data:image/png;base64,` favicon, and `packages/web/dist/favicon.ico` exists. Then run:

```bash
rg -n 'rel="icon" type="image/png" href="data:image/png;base64,' packages/web/dist/index.html
cmp packages/web/dist/favicon.ico packages/desktop/build/icon.ico
```

Expected: `rg` prints the matching lines, `cmp` exits 0.

- [x] **Step 6: Run the repo's mandatory verification**

Run: `pnpm typecheck`

Expected: exit 0, no TypeScript errors.

Run: `pnpm lint`

Expected: exit 0, no lint errors.

- [x] **Step 7: Review the changes and commit**

Run: `git diff --check && git status --short`

Expected: `git diff --check` exit 0; the status contains only the favicon implementation, tests, spec fixes and this plan.

```bash
git add packages/web/index.html packages/web/public/favicon.ico packages/web/test/webRemoteControlBootstrapShell.test.ts docs/superpowers/specs/2026-07-10-web-remote-control-favicon-design.md docs/superpowers/plans/2026-07-10-web-remote-control-favicon.md
git commit -m "fix(web): add remote control favicon"
```

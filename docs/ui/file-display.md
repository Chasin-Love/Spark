# File Display Utility

Added `packages/ui/src/lib/fileDisplay.tsx`, which formats file paths into uniform display fragments.

Default behavior:

- Shows the file icon
- Shows only the main file name

Optional capabilities:

- With `basePath` passed, outputs the secondary directory text of the relative path
- `showIcon` / `showFilePath` control whether the icon and path show
- `FileDisplayInline` reuses it directly in React components
- `createFileDisplayDom` reuses it in Lexical / native DOM scenarios

Example:

```ts
resolveFileDisplayDescriptor("/Users/dev/Projects/element-web/apps/web/src/Avatar.ts", {
  basePath: "/Users/dev/Projects/element-web",
});
```

Output semantics:

- file-icon: `typescript`
- file-name: `Avatar.ts`
- file-path: `apps/web/src/`

`PromptMentionNode` has switched to this utility, defaulting to "icon + file name".

## Office File Icons

- `.doc` and `.docx` map to `word.svg`, `.xlsx` to `table.svg`, `.pptx` to `powerpoint.svg`.
- Office extensions and asset file names are not one-to-one; the mapping must be maintained through `EXTENSION_ICON_ALIASES`, never by concatenating an extension into an asset path directly.
- Desktop and Web must each carry the same icon files in `public/material-icons`, so local `file://`, plain Web and mobile `/remote` all load through the existing `BASE_URL` rules.
- Icons only express file type and do not change Office files' preview, edit or remote workspace capability boundaries.

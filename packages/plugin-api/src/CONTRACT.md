# Plugin type package \`@zcode-dev/plugin-api\`

Design: \`docs/plugins/extension-host.md\` §17.9.

- The four entries (root, \`/manifest\`, \`/sessions\`, \`/protocol-v4\`) contain only \`export type { … } from\`, sourced only from \`@spark/shared/extension-host\` and \`@spark/shared/zcode-protocol-v4\`. No handwritten types, no runtime values exported; add new types in the protocol module first.
- \`package.json\`'s version equals \`EXTENSION_API_VERSION\` (engineering test \`test/version.test.ts\`). Bump both together when the capability table changes.
- In-repo consumers read \`src\` (tsconfig \`paths\` + project references); out-of-repo consumers read the \`dist\` from \`pnpm --filter @zcode-dev/plugin-api build\`: protocol declarations fully inlined, depending only on \`zod\`.
- Publishing to npm is manual by the user; the version equals \`EXTENSION_API_VERSION\`, and released versions are frozen (docs/plugins/plugin-publishing.md §3.3, §5).

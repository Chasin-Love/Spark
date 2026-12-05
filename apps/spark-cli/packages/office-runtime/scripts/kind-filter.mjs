/**
 * The format registry (src/adapters/parsers.ts, ui/viewers/registry.ts) has one line per format, with `// kind:<format>` at the end of the line;
 * only the format lines declared by the plugin are kept, and unmarked lines are kept as is.
 *
 * Split lines by /\r?\n/: .gitattributes does not constrain .ts line endings, and when Windows checks out CRLF a \r is left at the line end,
 * so marker matches anchored with `$` all miss, and a single-format plugin (such as Word) would bundle all renderers, parsers and their dependencies.
 */
export function keepKindLines(source, kinds) {
  return source
    .split(/\r?\n/)
    .filter((line) => {
      const kind = / \/\/ kind:(\w+)$/.exec(line)?.[1];
      return !kind || kinds.includes(kind);
    })
    .join("\n");
}

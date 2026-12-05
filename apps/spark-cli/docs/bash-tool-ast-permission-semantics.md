# Bash Tool AST Permission Semantics

## Background

The permission, read-only and concurrency-safety judgments of the Bash tool must avoid treating dynamic shell structure as an ordinary read-only command. A typical risk is `ls $(touch out.txt)`: the model appears to call `ls`, but the actual shell runs the `touch` inside the command substitution first.

So the Bash permission chain needs to identify command substitution, process substitution, subshells, pipelines, redirects and other nodes based on the Bash AST; complex commands or ones that cannot be normalized safely return to the conservative path, and are not auto-allowed as simple read-only commands.

## Third-Party Library Choice

- `bash-parser` provides a Bash AST, but the latest npm version is still `0.5.0`, published long ago, with insufficient maintenance activity and modern Bash coverage.
- The AST nodes of `tree-sitter` + `tree-sitter-bash` are complete, but the Node binding is a native package; in this repo's CLI build and cross-platform install chain it would introduce extra build/prebuild risk.
- `web-tree-sitter` already appears in indirect TUI dependencies, but it is a WASM/web binding and does not ship the Bash grammar; putting asynchronous WASM initialization into core permission judgment would add runtime complexity.
- `unbash` is a maintained pure TypeScript Bash AST parser with zero dependencies and a synchronous API, whose AST can structurally distinguish command/process substitution, redirect, assignment, pipeline, and/or and compound shell nodes, so it is used as the parser basis for Bash permission semantics.

## Semantic Boundaries

- Permission-related judgments parse the AST first, then extract the safe top-level simple command argv.
- On encountering command substitution, process substitution, subshells, functions, loops, conditionals, case, here-docs, parse errors or unknown dynamic structures, the permission matcher falls back open, and read-only / concurrency-safe return `false`.
- Simple read-only auto-allow no longer judges by command name alone, but uses a data-driven policy: first extract the simple command argv through the AST, then validate argv against the command-level `safeFlags`. Read-only arguments such as `tree -a` and `tree -L 2` can be auto-allowed, while arguments that write an output file such as `tree -o out.txt` are not in the safe flags and must return to the normal approval path.
- The display classification can still recognize top-level read/search/list commands such as `cat`, `rg`, `find` and `ls > out.txt`, but it serves only the UI / summary and takes no part in safety allow decisions; write semantics such as `sed -i*` and `find -exec/-delete` must override the display classification.

## Read-only Policy Structure

The Bash read-only judgment is designed as a combination of a multi-layer policy table and the executor, not a single allowlist:

- Main command safe flag policy: declares the allowed flags and argument types per command, covering commands such as `tree`, `sort`, `file`, `ps`, `date`, `fd` and `test`.
- Command-family subtables merged into the main table: command families such as git subcommands, `rg`, `pyright` and `docker logs/inspect` each maintain their own safe flags.
- Fallback allowlist and glob branch: allowed only when the command structure, arguments and dynamic features are all safe.
- Write/execute option rejection table: rejects options that write or execute, such as `find -delete/-exec/...`.
- Broader permission semantics such as path targets, read/write type, redirect and git internal paths are handled by a separate layer.

Spark currently implements first the core subset needed by Bash read-only auto-allow: AST safety checks, simple command restrictions, command-level `safeFlags`, argument type validation, combined short flags, `--flag=value`, `--` handling, and `find` write semantics rejection. When extending to other commands later, only the policy table may be changed, and no command-name special cases may be added in the executor.

The `sed` expression belongs to a different scripting language; the original `-i` and `w` blacklist missed the execute/write forms.
The read-only judgment is changed to a full-script allowlist, and a dangerous-instruction blacklist is not used. The parser only consumes the existing AST argv:

- Options only allow `-n/--quiet/--silent`, `-E/-r/--regexp-extended`, `--posix`, `-z/--zero-terminated`;
  short options can be combined, options must come before the script, and `--` can end options before the script.
- Printing requires quiet: the script consists only of `p`, `Np`, `N,Mp` (addresses are positive integers), joined by semicolons, and may carry input files.
- Substitution does not accept quiet, the zero-separator option or file arguments: it processes only standard input, and the script must fully match one
  `s/pattern/replacement/flags`, supporting only the `/` delimiter and `g/p/i/I/m/M` plus at most one `1-9` flag.
  Escapes support only `/`, backslash, `&`, `1-9` and the common regex metacharacters `. ^ $ * + ? ( ) [ ] { } |`; other escapes are rejected.
- Control characters in the script, a semicolon in the replacement, unknown options, `-e/--expression`, `-f/--file`, `-i/--in-place`,
  option-shaped arguments after the script (except a lone `-` input), extra commands and execute/write flags are all rejected for auto-allow.

Outside the subset it returns `readOnly=false`, `concurrentSafe=false`: Plan rejects by default, and Build requests approval.
Pipelines, command chains, supported wrappers and the Memory Agent reuse the same classifier. The display-layer recognition of `sed -i*` is kept,
and an authorized ordinary Bash can still run the original sed command.

2026-10-28 regression evidence: under Linux/GNU sed, the real executor and NodeExecutionAdapter in a temp directory
reproduced the old policy allowing `e`, the `e`/`w` flags of the substitution command and creating files, with no permission request event.
After the first fix that removed sed's read-only eligibility, the same set of Plan calls only emitted PermissionDenied, did not call the execution side, and created no files;
Build can still execute after approval, and cat/grep continue to be auto-allowed. The supplementary acceptance of the safe subset passed 49 real execution chain scenarios each on macOS/BSD sed and
Linux/GNU sed: safe printing and standard-input substitution execute directly, and dangerous or out-of-subset
scripts have zero execution and zero file changes under Plan; an ordinary Build `-e` print can still execute after approval. Windows was not tested.

### Archive Viewing, Windows Queries and git History (2026-11-14)

A batch of read-only commands commonly used by the Explore subagent under Plan is added to the list. The same list also decides whether Build skips approval,
what the Memory Agent can execute, and which segments a prefix authorization may omit, so every form must, under any combination of arguments, not write to disk,
not use the network, and not run other programs:

- `unzip`: must carry one of `-l`/`-v`/`-t`; accepts only `-q`, `-C`, `-O`/`-I <charset>`. `-d`, `-o`, `-p`, `-x`,
  `-T` (changes the archive timestamp) are all rejected. Info-ZIP has no long arguments, and `--` is not end-of-arguments but a "negate" marker
  (`unzip -l -- -l a.zip` cancels list mode and extracts, reproduced on 2026-11-14 with Info-ZIP 6.00), so in unzip, `unzip -Z` and
  zipinfo every word starting with `-` is validated as a whole by a callback against a character allowlist: it may consist only of letters allowed by that mode (after `-O`/`-I` it is a charset name),
  and `-`, `--` and other characters such as `:`, `^`, `$`, `/` are all rejected. The reason is that the generic argument table only checks words starting with `-[A-Za-z0-9_-]` as options,
  so `unzip -:-l a.zip` would be treated as a positional argument and let through, while Info-ZIP parses it as "turn on `:` then cancel `-l`" and extracts (reproduced the same day).
  The value of `-O` can be attached directly (`-Olatin1`), and the letters in the value do not count as list arguments.
  `unzip -Z` (must be the first argument) and `zipinfo` share the zipinfo argument table, and do not accept `-M` paging.
- `tar`: only list mode (`-t`/`--list`) is allowed, and the archive must be specified with `-f`/`--file`; the old-style `tar tzf a.tgz`
  and `-tfa.tar` are supported. Only `t v z j J f` and a few long arguments (compression formats, `--force-local`, `--wildcards`,
  `--exclude`, etc.) are recognized, and long arguments do not accept abbreviations. GNU tar treats an archive name with "no `/` before the colon" as a `host:path`
  remote archive, resolves the hostname and calls rsh; Windows drive letters `D:\x.tar`, `D:/x.tar` also hit it (the tar of Git Bash
  is GNU tar), so an archive name containing a colon must also be given `--force-local`.
  Exception note: `-z/-j/-J/--zstd` (and GNU tar's automatic recognition of compressed archives) call a fixed decompression program through PATH
  (gzip, bzip2, xz, zstd), only decompress a stream and do not write to disk; `-I`/`--use-compress-program`, which lets the command specify the program, is still rejected.
- `iconv`: does not accept `-o`/`--output`.
- `xxd`: arguments are recognized by prefix (anything starting with `-r` is reverse), and only exact safe forms are accepted; xxd stops parsing arguments after the first file name,
  and the word after it is the output file, so there is at most one positional argument.
- `command -v`/`-V`: only looks up the name resolution result. `command <program>` is still stripped by the wrapper and judged by the program itself.
- Windows queries: `dir` is like `ls` with no argument restriction (neither CMD dir nor GNU dir has write options); `findstr` accepts only `/` switches,
  and rejects `/F:`, `/G:`, `/D:` whose value is a UNC path; `where` accepts only `/R <directory>`, `/Q`, `/F`, `/T`;
  `whereis` is allowed per its argument table. None of the three accepts unknown arguments starting with `-`.
- `printenv` is not allowed: it would bring all environment variables (including API keys and tokens) into the model context,
  keeping the same boundary as `echo $TOKEN` and `env`, which need approval; looking up a single variable can also read a secret.
- git: `git --version` is allowed only in its exact form; `git log` adds `--follow`, `-L`, `-i`, `--not` and so on; `git ls-tree` is added;
  `git grep` adds `-r`, `-I`, `-m`, `-p`/`-W` and so on, and does not accept `-O` (pager program) or `--textconv`.
  The write check for git looks only at the global argument area before the subcommand: `-c`/`-C` after the subcommand (`git grep -c` counting,
  `git diff -C` finding copies) are judged by the subcommand argument table. `git -C` and `cd && git` are still rejected.

Wildcards: the policy sees only the argv before shell expansion. The read-only conclusion for `tar`, `unzip` (including `unzip -Z`), `zipinfo`, `iconv` and `xxd`
depends on the shape and number of arguments, and any word with an unquoted wildcard (`*`, `?`, `[...]`) is not considered read-only.
The reason is that an expanded file name may become an option (`--checkpoint-action=exec=...` makes tar run a program, `-o` makes iconv write a file),
or may add a positional argument that xxd treats as the output file. Patterns in quotes (such as `tar -tf a.tar '*.md'`) are unaffected;
brace expansion is already rejected as a dynamic word in the parse layer. On 2026-11-14 `tar -tf - *` running a program and
`xxd *.bin` overwriting a second file were reproduced with GNU tar 1.35. `findstr`, `where`, `dir`, `whereis` and `command -v` have no write or execute arguments,
and are not subject to this restriction.

The argument syntax of `tar` and `command` cannot be expressed with a safe flag table, and like `find` and `printf` they sit in the direct argv branch,
without changing the generic argument parser. When the runtime selects `cmd`/`legacy-shell` this list is not used, and the CMD read-only policy judges by CMD syntax instead (see 04-bash.md);
the git branch of the CMD policy reuses this list's `isGitReadOnlyCommand` and `hasDangerousGitGlobalOption`, so new git forms
(including "the write check looks only at the global argument area") also take effect under CMD; other new commands apply only to POSIX dialects such as Git Bash. For regression see `core/tests/bash-permission.test.ts`.

## Project-Level Command Prefix Permission

The command prefix registry and the readonly policy described earlier in this file are two independent layers: the former only decides which action scope to suggest saving when the user chooses
"always allow for this project", and the latter only decides whether a single invocation needs no approval.
No prefix registry hit may promote a command to readonly.

The prefix resolver reuses the same `unbash` AST. A safe simple invocation can use the build-time Fig registry
to skip known global options/values, and save executable + stable subcommand/action as
`"<prefix>:*"`; paths, URLs, file arguments and transient args do not enter the prefix. Wrappers are at most two layers deep,
and on save the wrapper and the user's original executable token are kept.

In the following cases the trimmed full command is saved as an exact match: parse failure, dynamic substitution, redirect,
unknown compound node, tokens that cannot be serialized unambiguously, dynamic env assignment, and high-risk shell/delete/permission-changing commands with no stable action
boundary. Each invocation of a compound command that needs approval generates its own
rule, at most five; more than five falls back to an exact match of the whole string.

When matching, first check the full raw exact, then do token-boundary prefix/wildcard
matching on the AST-safe invocations. `allow` holds only when all invocations needing approval are covered by the rule set; `deny`/`ask` hold as soon as any
invocation hits. So `npm run:*` must not match
`npm run test && rm -rf ...`, but several allow rules can together cover a safe compound command.

For the full protocol, storage and UI design see
`docs/superpowers/specs/2026-07-13-bash-command-permission-registry-design.md`。

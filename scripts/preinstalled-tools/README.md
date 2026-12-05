# Preinstalled tools resource building

Contracts: [General spec](../../docs/preinstalled-tools/README.md) and [LibreOffice spec](../../docs/preinstalled-tools/libreoffice.md). The tools only build resources and publish entries; they do not install system software, upload to a CDN, or modify the App catalog.

## Common layer

\`common/\` is the build boundary shared by all converters:

| Module | Responsibility |
| -------------------------------- | ----------------------------------------------------------------- |
| \`inputs.mjs\` | Download cache with fixed URL, size, SHA-256; isolated GPG verification; external command execution |
| \`archive.mjs\` | Safe relative links, fixed order/permissions/times, streaming tar.gz and digests |
| \`schema.mjs\` | Loads the App's shared resource contract, never copying a schema |
| \`structures.mjs\`, \`binaries.mjs\` | Mach-O, ELF, PE structures; macOS <= 13.0, GLIBC <= 2.28, program architectures |
| \`provenance.mjs\` | Digest snapshots of verified-source original files, \`LICENSES/\` and \`SOURCES.json\` summaries |
| \`paths.mjs\` | This run's packaging paths, undeclared relocation placeholders, per-file upstream path exemptions |
| \`package.mjs\` | Generates the archive and unpublished description after checking disk identity/required files/shared gates |
| \`publish.mjs\` | Accepts two publish addresses, generating one catalog tool entry |
| \`conda*.mjs\` | Fixed conda inputs, safe unpacking, prefix metadata, original sources, import closure and trimming |
| \`source-member.mjs\` | Extracts only specified upstream files from ZIP or tar.gz, keeping bounds and size limits |

Converters finish input validation and platform conversion first, write a \`zcode-tool-resource.json\` matching the recipe, collect licenses/sources, then call \`packageResource\`. \`resource\` uses \`platforms\`, \`binaryArch\`, \`entries\`, \`runtimeChecks\`, and the nested \`archive\`. The unpublished description has no download address, and \`validation.runtime\` is fixed as \`not-run\`; passing binary structure checks does not mean the target platform runs it.

\`SOURCES.json\` is the component list, each item holding \`component\`, fixed source \`url\`, \`sha256\`, and in-package \`licenses\` paths. LibreOffice records the official installer, the full verification fingerprint \`signingFingerprint\`, and the official source archive; unmodified fonts record the original fonts at a fixed commit; the VC++ runtime in the MSI keeps its official distribution source, with \`provenance.runtime.origin\` distinguishing MSI from explicit supplementary input. The CDN archive of GPL source archives belongs to the publish step.

### Build path gates

- This run's resource tree, build work directory, input cache, output directory, user home, and username path segments are always forbidden. Raw paths, JSON escapes, POSIX forms, and file URLs are all checked.
- All declared \`rewrite\` placeholders and known conda placeholders may appear only in the corresponding declared files. Scans keep cross-chunk prefixes and do not truncate on NULs or UTF-8 paths in binaries.
- Each recipe \`upstreamBuildPaths\` item is \`{prefix, source}\`; prefix is a non-root absolute upstream build path prefix, source the corresponding verified input URL. Source verification accepts an official signature or a recipe-fixed digest. Common build roots and these explicit prefixes are all scanned.
- The converter must call \`captureVerifiedFiles\` after source verification succeeds and before the original tree is rewritten, recording each original file's digest and input source. An upstream prefix is exempted only when the file's current location, current bytes, and source all match.
- Resource views, configs, constraint files, \`LICENSES/\`, and other generated or added files do not enter the original-file snapshot. Upstream exemptions cannot cover local paths or undeclared relocation placeholders.
- Generated \`.pyc\` files are audited separately only when they need to inherit a declared upstream prefix. The converter passes an in-package relative \`pycInterpreter\`; the common layer checks the corresponding \`.py\`'s original source, digest, and prefix, then independently recompiles with the resource interpreter, fixed optimization level, \`unchecked-hash\`, and the actually effective \`PYTHONHASHSEED=0\`, comparing full bytes. Any mismatch lists the file and fails. Other generated files are out of scope; unmodified upstream pyc keeps checking by original bytes.
- Static scans do not prove relocatable runs; runtime checks and install acceptance with space- and CJK-containing directories are also required.

## LibreOffice converter

Recipes live in \`libreoffice/recipes/\`, pinning installer, detached signature, fonts, licenses, and source archive digests. Existing inputs are checked for size and digest first; missing inputs download with a size cap, the cache publishing atomically via same-directory hard links, never overwriting an input completed earlier. The tool has no switch to skip signatures.

```sh
node scripts/preinstalled-tools/libreoffice/convert.mjs \
  --recipe scripts/preinstalled-tools/libreoffice/recipes/libreoffice-26.8.1-darwin-arm64.json \
  --input-dir inputs --output-dir artifacts --public-key release-key.asc
```

\`inputs\` and \`artifacts\` should live outside the repo. GPG verifies the fixed full fingerprint \`C2839ECAD9408FBE9531C3E9F434A1EFAFEEAEA3\` in an isolated temp keyring, not modifying the user's GPG config. Fingerprint source: [official release engineering note](https://lists.freedesktop.org/archives/libreoffice/2015-February/066756.html).

- macOS uses the system \`hdiutil\`, \`codesign\`, \`lipo\`. The original \`.app\` is verified before and after copying, keeping the seal unchanged; the standalone \`resource-base\` provides bundled fonts via in-package relative links. Entries set the brand resource URL and default \`osx\` backend per the resource definition.
- Windows uses \`msiextract\`, \`msiinfo\`, \`gcab\`. VC++ DLLs are extracted from the CAB by the signed MSI's File/Media identity and checked for PE architecture and plain/delay import closure; architecture is not guessed from the System64 directory, and different original files are not overwritten. Selected DLLs register into the original-file snapshot by MSI address and selection-time digest, and their Microsoft build-machine PDB paths must still be declared in the recipe and verified byte by byte.
- Linux extracts only the deb's data archive and does not run maintainer scripts. Entries must be ELFs of the matching architecture; the GLIBC gate for all ELFs runs in the common layer. System shared libraries and target-platform runs still need separate verification.

Each build uses a fresh output directory. Comparing two \`.tar.gz\` byte counts and SHA-256s proves determinism; the tool refuses to overwrite an existing archive or description. The formal catalog still needs legal review, CDN publishing, and real run acceptance.

## Publish entries

```sh
node scripts/preinstalled-tools/common/publish.mjs \
  --artifact artifacts/resource.artifact.json --display-name LibreOffice \
  --out catalog-entry.json
```

The command writes \`archive.path\` by resource identity (\`<toolId>/<resourceId>/<resourceId>.tar.gz\`) and does not accept download address arguments. Download bases are the App's call, see the spec's "download addresses"; on upload the archive goes at the same path under each base. Output is only the entry file; nothing is uploaded.

Engineering verification:

```sh
pnpm test:engineering scripts/preinstalled-tools/common scripts/preinstalled-tools/libreoffice
```

Small fixtures verify gates and determinism; they do not replace real acceptance of official signatures, fonts, document conversion, macros, install paths, and other operating systems.

## conda common boundary and qpdf

```text
Fixed package name / version / build / URL / SHA-256
  -> prepareCondaPackages (unpacks .conda or tar.bz2 after checks, executing no scripts)
  -> assembleCondaPrefix (unique candidate prefix and original source snapshot)
  -> resolveCondaClosure (entry -> import table -> libraries and symlinks)
  -> recipe.files (one resolution, written into the reviewed lock)
  -> writeCondaPayload (keeps only locked contents, corresponding rewrites, licenses and sources)
  -> packageResource (all common gates -> archive)
```

Both \`info/paths.json\` and the old \`info/files\` / \`info/has_prefix\` are supported. When both prefix sources exist they are checked for agreement; all prefixes of kept files enter \`rewrite\`, and trimmed files like pkgconfig leave no dangling declarations. The in-package rendered \`rendered_recipe.yaml\` or \`meta.yaml\` provides source URLs and digests; newer rattler's \`finalized_sources\` and \`finalized_cache_sources\` merge into the final source record, and the recipe's source field is read only when there is no final source; license text aggregates from \`info/licenses/\` (\`info/license.txt\` for old packages). \`licenseFiles\` may explicitly list payload licenses like in-package \`share/licenses/\`; \`extraLicenses\` may supplement full license inputs with fixed official URL, size, SHA-256. Both enter \`LICENSES/\`, and extra inputs are kept with recipe and artifact provenance. Missing licenses still reject; a build-script license from \`info/recipe/LICENSE\` cannot substitute for a runtime library license.

Official conda v2 inputs like NSS may place plain license files under \`info/licenses/\` into the payload volume. The common unpacker allows plain files to cross volumes only at this path; path safety, size limits, and the no-overwrite rule are unchanged. Other metadata in the payload volume (indexes, recipes, links) is still rejected. Licenses do not become runtime payload because of this; they are still trimmed per the package's file manifest and summarized separately into \`LICENSES/\`.

Conda package inputs may use \`sourceArchives\` to explicitly supplement original HTTP sources with HTTPS assets, each still with fixed \`filename\`, \`url\`, \`sizeBytes\`, \`sha256\`. URLs only allow a protocol upgrade of the original address's same host/path/query, and the SHA must equal the in-package original recipe; \`prepareCondaPackages\` actually verifies against cache or download. Unknown, unverified, or digest-mismatched replacements are rejected. \`writeCondaPayload\` returns \`sourceArchiveVerifications\`; the converter writes the original HTTP addresses and the verified HTTPS assets into artifact provenance, and \`SOURCES.json\` uses only the latter.

The input cache is partitioned by package digest, so same-named packages of different platforms do not overwrite each other. \`.inputs.json\` is only a fixed-source manifest, **not a built resource**. The actual binary dependency closure resolves first, then upstream diagnostic prefix declarations are reviewed; missing libraries, files missing from the lock, or runtime architecture mismatches all reject. System libraries are identified only by each target system's explicit boundary; the build machine's installed libraries are not used to patch holes.

```sh
node scripts/preinstalled-tools/qpdf/resolve.mjs \
  --inputs scripts/preinstalled-tools/qpdf/recipes/qpdf-12.4.2-linux-x64.inputs.json \
  --input-dir inputs --out qpdf-linux.recipe.json
node scripts/preinstalled-tools/qpdf/convert.mjs \
  --recipe qpdf-linux.recipe.json --input-dir inputs --output-dir artifacts
```

\`resolve\` only generates new files, never overwriting a reviewed recipe; a closure lock is not structural or run acceptance. The qpdf converter requires \`files\` to exactly equal the actual transitive closure, never pulling headers, static libraries, docs, or extra commands into the resource.

## Pandoc converter

Each platform's recipe pins the official binary archive and the same-version Hackage source archive, extracting only \`pandoc\` and \`COPYRIGHT\`. macOS requires Apple anchoring with Team ID matching the recipe, and the binary is not rewritten. Other platforms only check structure and do not execute via host emulation. The Windows x64 resource's \`platforms\` also includes Windows arm64.

```sh
node scripts/preinstalled-tools/pandoc/convert.mjs \
  --recipe scripts/preinstalled-tools/pandoc/recipes/pandoc-3.1.12.2-darwin-arm64.json \
  --input-dir inputs --output-dir artifacts
```

The unpublished description's \`provenance.sourceArchives\` holds source inputs that must be archived with the GPL resource; publish upload still belongs to the publish stage. When an old published asset is first found without a public SHA-256, the input is fetched by fixed official URL and size and its source/signature verified, and only after the digest is established is it written into the recipe; the production conversion entry has no skip-digest mode.

Pandoc body comparison samples are generated by \`pandoc/fixtures/create_samples.py\` (python-docx), with fixed document properties and ZIP times. Heading1 marks body titles. Word's Title style is read by Pandoc as \`meta.title\`, which default non-standalone plain/markdown does not render; this existing boundary and body integrity are recorded separately, and body samples cannot prove all Word styles are intact.

### Non-run binary templates

The recipe's \`architectureExceptions\` items each fill \`path\`, \`sha256\`, \`source\`, \`purpose\`. Paths must be exact, no wildcards; only PE data files not matching \`binaryArch\` may be declared. Nonexistent, digest-mismatched, source-mismatched, unneeded exceptions, or anything that is an entry, runtime check, rewrite, or import-table-reachable dependency fails the build.

The converter must capture original file digests after the official signature or recipe-fixed digest check succeeds, passing them to the common layer via \`checkedSourceFiles\`. Diagnostic build paths and architecture templates use the same original-file source and digest snapshot; two sets of source facts are not maintained. Generated files are not in this snapshot. Architecture exceptions only skip PE architecture consistency; license, source, path, relocation, and binary structure checks still run.

Dependency protection reads PE plain and delay imports, Mach-O dylib commands, and ELF DT_NEEDED, conservatively treating all same-named local candidates as reachable. Dynamic-load purposes still need the recipe's source and purpose declarations reviewed. The current LibreOffice macOS arm64 and Linux x64 recipes each list only the ten verified mismatched templates; other targets must verify per upstream input on actual rebuilds and cannot copy the architecture exceptions.

## Poppler converter

Poppler and poppler-data input locks follow the conda common tooling. The four entries are \`pdftoppm\`, \`pdftotext\`, \`pdfimages\`, \`pdfinfo\`; a full recipe's \`files\` must exactly equal the four entries' transitive library closure plus poppler-data's \`share/poppler/\` file tree; one file short or one extra command rejects. A Windows x64 resource may also declare Windows arm64; other platforms must use the host architecture.

```sh
node scripts/preinstalled-tools/poppler/resolve.mjs \
  --inputs scripts/preinstalled-tools/poppler/recipes/poppler-26.10.0-darwin-arm64.inputs.json \
  --input-dir inputs --out poppler-mac.recipe.json
node scripts/preinstalled-tools/poppler/convert.mjs \
  --recipe poppler-mac.recipe.json --input-dir inputs --output-dir artifacts
```

The converter generates \`etc/fonts/fonts.conf\`, never copying conda's host config or extra includes. Fonts come only from system and user directories; Windows uses fontconfig's \`WINDOWSFONTDIR\`, \`WINDOWSUSERFONTDIR\` resolution; the cache uses \`prefix="xdg"\`. All four entries set \`FONTCONFIG_FILE\`. File rewrites still come from the actually kept files' conda metadata, and generated config does not inherit upstream path exemptions. Both version checks use \`-v\`, and the shared installer checks merged stdout and stderr.

\`provenance.sourceArchives\` holds all kept components' upstream source addresses, digests, and license references for publish-stage archiving; the converter does not upload. The PP-01 fixed sample can be generated by \`poppler/fixtures/create_cid_sample.py\`. The generator uses pypdf to parse actual fonts, content streams, and encodings, confirming a \`UniGB-UCS2-H\` PDF with no embedded fonts and no ToUnicode; its structural proof does not replace Poppler text and visual acceptance run through installed entries.

### Fixed byte slots for directory prefixes

Resource rewrite modes are text, binary, binary-dir-prefix. The first two keep their existing semantics. Directory prefixes that must preserve compile-time string length are listed by the recipe's binaryDirPrefixFiles as exact relative file paths; no wildcards. Conda metadata never auto-upgrades the mode, and selectDirectoryPrefixRewrites only changes a listed file's existing single binary declaration to the new mode; missing, text declarations, or duplicate selection all reject.

packageResource/validateResource also accept binaryDirPrefixFiles, checking they correspond item by item to new-mode files, are not a Windows resource, and every placeholder's successor is /, NUL, or EOF. The build gate and installer share the common Node pure-byte algorithm. The new mode only swaps the placeholder slot for the install directory and pads to the original width with /, not moving suffixes and not writing NUL; an over-long UTF-8 path is still unsupported, and the original binary still zero-pads at the string end. The App's file IO, cancel, re-signing, and publish transactions keep their original owners and do not move into the engineering tools.

# knip.dev (upstream source snapshot)

> This directory is a trimmed mirror of the Knip V6 docs site source. It is not part of the Spark workspace and cannot be built
> independently in this repo. The upstream monorepo paths the generator needs and some plugin pages were not copied with the mirror. Actual project behavior follows
> the Knip version installed at the repo root, its config and its command output.

The source of [knip.dev][1].

[1]: https://knip.dev

## Source and Licensing

- Upstream repo: [webpro-nl/knip](https://github.com/webpro-nl/knip), original directory `packages/docs`.
- Verified version: Knip 6.0.6, upstream commit [`d5d20e5e21d64590c0e735c6bc840295cda665cd`](https://github.com/webpro-nl/knip/tree/d5d20e5e21d64590c0e735c6bc840295cda665cd/packages/docs). All 169 originally imported files match the Git blob SHA-1 of the corresponding files at that commit; the original import did not record the upstream revision，此处记录内容比对确认的参考版本，不宣称它是唯一可能的来源提交。后续本地修改包括本 README 的镜像说明与许可材料。
- Knip's original source and docs use ISC; the original copyright and full license text are kept in [LICENSE](LICENSE), taken from the root `license` file at the pinned commit above.
- Fonts in the mirror keep their own licenses, not replaced by Knip's ISC:
  - `public/fonts/SourceSansPro-Regular.otf`: in-font version 2.020, covered by the [Source Sans Pro 2.020 license](licenses/SourceSansPro-2.020-LICENSE.txt), SIL OFL 1.1.
  - `src/fonts/6x*.woff2`: in-font versions 2.045 (regular) and 1.095 (italic), covered by the [Source Sans Pro 2.045/1.095 license](licenses/SourceSansPro-2.045-1.095-LICENSE.txt), SIL OFL 1.1.
  - `src/fonts/hack-regular-subset.woff2`: in-font version 3.003, covered by the [Hack 3.003 license](licenses/Hack-3.003-LICENSE.md), keeping the MIT, Bitstream Vera and DejaVu public-domain notices.

The above is registered in the root `third-party/copied-components.json`; pinned sources and original byte hashes are generated and verified together with `THIRD-PARTY-NOTICES.md` and `third-party/inventory.json`. License material should be re-verified whenever the mirror is updated.

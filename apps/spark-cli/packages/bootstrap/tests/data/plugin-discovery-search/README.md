# SearchPlugins Offline Evaluation

Run from the repo root. Neither command accesses the network or the user's plugin store:

```sh
pnpm exec tsx apps/spark-cli/packages/bootstrap/tests/data/plugin-discovery-search/evaluate.mjs
pnpm exec tsx apps/spark-cli/packages/bootstrap/tests/data/plugin-discovery-search/evaluate.mjs --performance
```

**Sample.** On 2026-11-02 a merged catalog of the actually installed official marketplace was frozen, and the SHA-256 of the original file is
`4f60208ff9802b1e9fa9f8b08a577e180a82ff05bccade080927bc4d059f8ca5`. Of the 68 entries, after excluding retired plugins and the internal runtime host, 66 are kept.
`catalog.json` keeps only the store information that takes part in ranking: the name, the multilingual display names and descriptions, the category and the example prompts. No plugin, URL, cache path or actual install state was copied.
The evaluation script uniformly fills in the official ID and the not-installed state; the state does not take part in scoring.

**Labels.** `queries.tsv` has 64 queries written in advance from the catalog capabilities, including Chinese and English, mixed queries, full names and natural-language tasks. Each query is labeled with one or more target plugins, and the relevance is binary.
32 are selected for parameter comparison, and the other 32 are held out; 7 of them are marked as weak cases in advance. The labels are frozen first, then the scoring is run. Parameters are not tuned on the held-out results.
Recall@10 is the share of labeled plugins hit in the top ten, and nDCG@10 is discounted by rank, with multiple targets normalized by the ideal top ten; all figures in the table are equal-weight averages over the queries.
This dataset is used for regression, and does not represent the online query distribution.

| Set          | Queries | Old Recall@10 | BM25 Recall@10 | Old nDCG@10 | BM25 nDCG@10 |
| ------------ | ---: | -----------: | -------------: | ---------: | -----------: |
| Tuning       |      32 |        0.4688 |         1.0000 |      0.4256 |       0.9539 |
| Held out     |      32 |        0.5000 |         1.0000 |      0.4707 |       0.9654 |
| Held-out weak cases |  7 |        0.0000 |         1.0000 |      0.0000 |       0.9473 |

The baseline is the 4:1 name/detail substring rule of the original implementation, with the same batch of visible entries as input. The spec parameters are name weight 4, detail weight 1, `k1=1.2`, detail `b=0.75`.
On the tuning set, name weight 2 gives 0.9654 and weight 6 gives 0.9476; with the weight fixed at 4, `(k1,b)=(0.8,0.5)` and `(1.6,0.9)` both give 0.9654. The spec values are kept here, and are not claimed to be globally optimal.
For example, "find the attendee report of Tencent Meeting" went from a miss to first place, and "help me automate operating desktop apps" went from a miss to second place.

**Pure search time.** Node 24.14.0, macOS arm64, M4 Pro. Each size is first warmed up 8 times, then rotates through 8 Chinese and English queries.
`searchPluginCatalog` is timed directly, covering filtering, tokenization, ranking, the necessary cursor and summary; it excludes catalog refresh, install state reads or the network.
The synthetic catalog reuses the real field distribution, and assigns a different ID to each record.

|    Entries | Samples | p50 (ms) | p95 (ms) |
| ---------: | -----: | --------: | --------: |
| 66 (real)  |     100 |     0.74 |     1.07 |
|      1,000 |     40 |     13.51 |     15.09 |
|     10,000 |     20 |    147.62 |    178.48 |

The 50 ms acceptance line applies only to the real catalog; the script asserts on that p95 and on the held-out set ranking. The synthetic sizes are used to observe the per-recompute cost this time.

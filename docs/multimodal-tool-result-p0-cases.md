# Multimodal tool result P0 regression cases

## Goal

Verify that when Spark converts MCP/built-in tool results into Anthropic `tool_result.content[]`,
multiple text blocks, images and status text are not silently lost in the BigModel Anthropic-compatible API.

This case group covers two boundaries at once:

```text
tool/MCP CallToolResult
        ↓
Spark model-content projection
        ↓
Anthropic tool_result.content[]
        ↓
BigModel compatibility projection
        ↓
model-visible content
```

The P0 runner only reads environment variables; no API key is saved in code or fixtures:

```bash
ANTHROPIC_API_KEY=... \
SPARK_MODEL=glm-x-preview-f \
SPARK_BASE_URL=https://open.bigmodel.cn/api/anthropic \
node scripts/multimodal-tool-result-p0.mjs
```

## Cases

| ID                         | Input block order                      | Target                                   | Failure meaning                |
| -------------------------- | -------------------------------------- | ---------------------------------------- | ------------------------------ |
| `text-three-blocks`        | `text0, text1, text2`                  | all three nonces visible, order unchanged | the compat layer silently drops later text |
| `mcp-text-image-text`      | `text, image, text`                    | both texts and the in-image marker all visible | a plain MCP mixed result loses blocks |
| `android-screenshot-shape` | `text, image`                          | metadata and the in-screenshot marker both visible | the Android screenshot image is lost |
| `ios-screenshot-shape`     | `text, image`                          | metadata and the in-screenshot marker both visible | the iOS screenshot image is lost |
| `browser-multiple-images`  | `imageA, imageB, text`                 | both images and the text all visible     | Browser Use later image or text lost |
| `cua-observation`          | `image, frame_ref, ax_tree, outcome`   | raster, frame, AX tree and outcome all visible | CUA state barrier/action constraints lost |
| `multiple-tool-results`    | two independent `tool_result`s, each with two text blocks | the result of every `tool_use_id` fully visible | projection truncation across multiple tool results |

Every marker is uniquified by a nonce generated per run; the prompt contains no marker values, so the model cannot guess the answer from instructions.

## Verdicts

- `PASS`: HTTP 200, the model output contains all of the case's markers in the correct order.
- `FAIL`: HTTP 200 but any marker is missing, or the order is wrong.
- `BLOCKED`: the model service returns a service status like 403, 429 or 529; that cannot be judged a chain pass or failure.

`scripts/multimodal-tool-result-p0.mjs` only verifies the compat API semantics; the real Spark chain needs separate confirmation that the raw
`content[]` Spark sends matches the tool output.

Capture results serve only as chain evidence; no API key or image base64 is written into test fixtures.

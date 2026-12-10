# MCP Image Payload Test Server

## Purpose

`scripts/mcp-image-payload-test-server.mjs` is a local debugging stdio MCP server for verifying the inline / artifact split logic of MCP image results. It generates a valid PNG and pads bytes through a PNG `tEXt` ancillary chunk, bringing the image content's base64 payload close to a target size.

## Tool

Configure the MCP server name as `zcode_image_payload_test` and the tool name as `emit_image`.

Input:

- `preset`：`tiny`、`below_limit`、`just_over_limit`、`large`、`huge`
- `base64Bytes`: manually set the target base64 payload byte count; overrides `preset`
- `label`: optional text label
- `dataUrl`: optional; when `true`, returns a data URL in the image `data` field

The default preset is `below_limit`, about `180 KiB` base64; `just_over_limit` is about `210 KiB` base64, used to verify that past `200 KiB` the payload is saved as a binary artifact and only a path/URI is returned.

## Local Spark Configuration

The Spark Agent MCP user config lives in `mcp.servers` of `~/.spark/cli/config.json`. For local testing, add:

```json
{
  "mcp": {
    "servers": {
      "zcode_image_payload_test": {
        "type": "stdio",
        "command": "node",
        "args": ["/Users/dev/workspace/z-code/scripts/mcp-image-payload-test-server.mjs"]
      }
    }
  }
}
```

After changing the config, start or restart a Spark Agent session so the MCP list reloads.

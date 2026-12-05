# Image Search for Spark

A small local MCP server (`dist/server.mjs`, stdio, no dependencies) so the agent can look up openly licensed
illustrations and reference images. Tool: `image_search` (query, count), namespaced `plugin:image-search:image_search`.

- No account, no vendor login, no model-vendor server. Default backend: Openverse (https://api.openverse.org/v1/images/).
- Use another backend by setting `SPARK_IMAGE_SEARCH_URL` to a service that answers like Openverse
  (`{"results":[{"title","url","thumbnail","creator","license","license_version","foreign_landing_url"}]}`).
- `SPARK_IMAGE_SEARCH_TIMEOUT_MS` changes the 20 s request limit.
- Results carry creator and license. Check the license before using an image in a published work.
- Test: `node test-server.mjs` (local fake backend).

# Spark Image Search Plugin

[English](./README.md)

This plugin registers the official Spark image-search MCP service, so the Agent can search for illustrations and reference pictures when making documents, presentations, posters or web pages.

## Included components

- MCP service `image_search` (HTTP), with the namespace `plugin:image-search:image_search`.

## Prerequisites

- The Spark session is logged in and can reach `${FORGE_BASE_URL}`; the service uses Spark's official JWT authentication, and no Token or API Key needs to be configured by hand.
- A network environment that can reach the Spark API.
- A new Spark session is needed after installing or updating the plugin.

## How to use

After installing, just ask for pictures in natural language, for example "find a photo of a wind farm for the cover", and the Agent will call the image-search tool.
Plugins such as `documents`, `pdf` and `presentations` no longer bundle this MCP service. When image search is needed during document making,
install this plugin together with them.

## Notes

- This plugin only declares an MCP service, and contains no commands, skills, hooks or agents.
- Search results come from third-party image libraries through the Spark service; confirm the image licenses yourself before delivering externally.

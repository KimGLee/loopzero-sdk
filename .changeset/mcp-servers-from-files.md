---
"loopzero-sdk": patch
---

The servers in `.loopzero/mcp.json` start in a run. `settingSources: ["project"]` reads the file of the project and `"user"` the one in `~/.loopzero`; a server in `mcpServers` wins over one of the same name. They used to be read and left out of every run on a real model ([#56](https://github.com/getloopscale/loopzero-sdk/issues/56)). An entry with neither `command` nor `url` fails the send with `mcp_config_invalid`.

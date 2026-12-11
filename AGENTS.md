# Instructions for AI agents

## Installing Figma MCP Bridge for a user

The bridge has two halves: an MCP server (you can install it) and a Figma plugin (only the user can add it). Adding the MCP server alone does NOT work. Assume the user knows nothing about MCP or plugins.

1. Check `node -v` (18+). If Node is missing, tell the user to install it from https://nodejs.org.
2. Make sure the repository is in a permanent folder (not Downloads or a temporary directory); ask before moving it.
3. Run `cd server && npm install && npm run build`.
4. Add the server to the MCP config of the app the user works in, keeping the existing servers. Use absolute paths, for `node` too (GUI apps often lack PATH):
   `{"mcpServers": {"figma-bridge": {"command": "/abs/path/to/node", "args": ["/abs/path/to/server/dist/index.js"]}}}`
5. The plugin is already built (`plugin/dist`). Do not rebuild it.
6. **Always finish with this message**, in the user's language, with the real absolute path filled in:

   > Two steps are left and only you can do them:
   > 1. In the Figma desktop app open any file → Plugins → Development → Import plugin from manifest… → choose `<ABSOLUTE PATH>/plugin/manifest.json`.
   > 2. Quit this AI app completely (macOS: Cmd+Q) and open it again.
   >
   > Then run Plugins → Development → Figma MCP Bridge in Figma. It should say "Connected". If it says "Disconnected", restart the AI app once more, wait a few seconds and write to me.

Never say the installation is finished without that message.

## When the plugin shows "Disconnected" or no files are connected

Call `list_files`. If it returns nothing, tell the user in plain words: (1) is the plugin running in Figma desktop? (2) restart the AI app completely; (3) then check the MCP server status in the app's settings. The plugin reconnects by itself, there is no need to reinstall it. See "It says Disconnected" in README.md.

## Talking to the user about "the server"

The user does not know what a server is. "The server is running" only means their AI app is open; "the server is not running" means it is closed. Say "open your AI app", or "quit it completely and open it again".

## Reading Figma comments

`get_comments` needs a personal access token. Explain the steps from "Let your agent read comments" in README.md. The user puts the token into the config themselves; never ask them to paste it into the chat.

## Designing

Follow `skills/figma-bridge-design/SKILL.md`: auto layout by default, never a rectangle as a background. In Claude Code, offer to copy that folder to `~/.claude/skills/`.

## Working on the code

Server: `server/src`, plugin: `plugin/src`. Build each with `npm run build` in its folder. Do not edit `dist/` by hand.

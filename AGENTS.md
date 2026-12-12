# Instructions for AI agents

## First: is there an older copy?

Before installing, look: the `figma-bridge` entry in the MCP configs of the user's AI apps shows where the current server lives; also check `Documents` and `Downloads` for a `figma-mcp-bridge*` folder. If you find one:

1. Tell the user in one sentence that an older copy exists and you are replacing it.
2. If it is a `git clone` of `kinnightt/figma-mcp-bridge` with no local changes: `git pull`, then step 3 below. The plugin path stays the same, so nothing has to be re-imported.
3. Otherwise (a ZIP, another fork, the original): install the new one as described below. If the old folder already has the name you need, rename it to `figma-mcp-bridge-old`. **Do not delete it** until the new one works, and then only if the user agrees.
4. Point **every** `figma-bridge` entry, in all apps, at the new folder; never keep two entries. Keep the existing `env` (it may hold the user's token) and do not print it.
5. Ask the user to quit all AI apps completely and close any terminal windows or scripts that run the old server: an old server keeps the port and the plugin would talk to it.
6. In Figma the user removes the old "Figma MCP Bridge" from the development plugins (Plugins → Manage plugins) before importing the new manifest, so that there are not two with the same name.

## Installing Figma MCP Bridge for a user

The bridge has two halves: an MCP server (you can install it) and a Figma plugin (only the user can add it). Adding the MCP server alone does NOT work. Assume the user knows nothing about MCP or plugins.

1. Check `node -v` (18+). If Node is missing, tell the user to install it from https://nodejs.org.
2. Put the repository in a permanent folder the user can find: `Documents/figma-mcp-bridge` in their home folder. Never leave it in Downloads, a temporary directory or a per-chat workspace (such as `Documents/Codex/<date>/<chat>`); ask before moving an existing copy.
3. Run `cd server && npm install && npm run build`.
4. Add the server to the MCP config of the app the user works in, keeping the existing servers. Use absolute paths, for `node` too (GUI apps often lack PATH):
   `{"mcpServers": {"figma-bridge": {"command": "/abs/path/to/node", "args": ["/abs/path/to/server/dist/index.js"]}}}`
   **ChatGPT desktop / Codex uses another format.** Either Settings → MCP servers → Add server → STDIO, or `codex mcp add figma-bridge -- /abs/path/to/node /abs/path/to/server/dist/index.js`, or in `~/.codex/config.toml` (single quotes keep Windows backslashes):

   ```toml
   [mcp_servers.figma-bridge]
   command = '/abs/path/to/node'
   args = ['/abs/path/to/server/dist/index.js']
   ```

   After that the user restarts the app and starts a **new chat**.
   **Windows:** find node with `where node`; in JSON write backslashes twice; "quit the app" includes its icon near the clock.
5. The plugin is already built (`plugin/dist`). Do not rebuild it.
6. **Show the user the plugin file**, because they do not know where you put it. Open the file manager with `manifest.json` selected:
   - macOS: `open -R "<ABSOLUTE PATH>/plugin/manifest.json"`
   - Windows: `explorer /select,"<ABSOLUTE PATH>\plugin\manifest.json"` (backslashes; explorer may report a non-zero exit code even when it worked)

   If you cannot run it, say so; the path in the message below is enough on its own.
7. **Always finish with this message**, in the user's language, with the real absolute path filled in (use backslashes and the Ctrl+V variant on Windows):

   > Two steps are left and only you can do them:
   > 1. In the Figma desktop app open any file → Plugins → Development → Import plugin from manifest…. A window for choosing a file opens. Copy this path:
   >    `<ABSOLUTE PATH>/plugin/manifest.json`
   >    In that window press Cmd+Shift+G (Windows: click the "File name" field), paste it (Cmd+V / Ctrl+V) and press Enter, then Open.
   >    I have also opened the folder for you: the file is highlighted there.
   > 2. Quit this AI app completely (macOS: Cmd+Q) and open it again.
   >
   > Then run Plugins → Development → Figma MCP Bridge in Figma. It should say "Connected". If it says "Disconnected", restart the AI app once more, wait a few seconds and write to me.

Never say the installation is finished without that message.

## No `figma-bridge` tools? Do not work around it

If you have no `figma-bridge` tools in this chat, the server is not connected to the app. Help the user add it to the app's MCP settings (step 4 above), restart and open a new chat. **Do not** start the server yourself, do not ask the user to run commands or scripts to feed changes into Figma, and do not write your own client for it. The user must never be the one who "presses run" for each edit.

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

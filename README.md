<div align="center">

# Figma MCP Bridge

**Let your AI agent read and edit Figma files, without API limits on design access.**

**English** · [Русский](README.ru.md)

[Quick Start](#quick-start) · [Comments](#let-your-agent-read-comments) · [What's new](#whats-new-in-this-fork) · [Tools](#available-tools) · [How it works](#how-it-works)

</div>

<br>

> **Based on [gethopp/figma-mcp-bridge](https://github.com/gethopp/figma-mcp-bridge)** (MIT license, © GETHOPP LTD, see `LICENSE.md`). This is an independent fork of version 0.0.25 with `set_reactions` ported from v0.0.29. The differences from the original are listed in [What's new in this fork](#whats-new-in-this-fork). The original keeps evolving separately; its updates do not arrive here automatically.


> [!NOTE]
> Requires the Figma desktop app (macOS/Windows). The browser version of Figma does not support importing development plugins.

While other Figma MCP servers like [Figma-Context-MCP](https://github.com/GLips/Figma-Context-MCP/) exist, one issue is the [API limiting](https://github.com/GLips/Figma-Context-MCP/issues/258) for free users: the limit for free accounts is 6 requests per month, yes **per month**.

Figma MCP Bridge is a solution to this problem. It is a plugin + MCP server that streams live Figma document data to AI tools without hitting Figma API rate limits, so it is Figma MCP for the rest of us.

It supports **multiple Figma files connected simultaneously**: open the plugin in each file and your AI agent can query any of them by `fileKey`.

It also includes a set of **write tools** for agent-driven edits, see [Editing Notes](#editing-notes) below.

<br>

<br>

## Quick Start

You need: the **Figma desktop app**, **[Node.js 18+](https://nodejs.org)** and an AI app with MCP support (Claude, Cursor, ...).

<br>

### The easy way: let your agent do it

Paste this to your agent:

> Install the Figma MCP Bridge from https://github.com/kinnightt/figma-mcp-bridge. Follow AGENTS.md in that repository, and at the end tell me step by step what I have to click myself.

The agent can install the server, but **it cannot add the plugin to Figma or restart your AI app: those two are on you.** It should show you the plugin file and give you its full path. If it did not, ask: "Where is the plugin's manifest.json? Open that folder for me."

<br>

### By hand

**1. Download** this repository (`git clone https://github.com/kinnightt/figma-mcp-bridge.git`, or **Code → Download ZIP** and unpack it). Put the folder somewhere permanent: if you move or delete it, the bridge stops working.

**2. Install the server** (in a terminal, inside the folder):

```bash
cd server && npm install && npm run build
```

**3. Add the server to your AI app.** Use the real full path to the folder:

```json
{
  "mcpServers": {
    "figma-bridge": {
      "command": "node",
      "args": ["/full/path/to/figma-mcp-bridge/server/dist/index.js"]
    }
  }
}
```

For Claude Code, one command does the same: `claude mcp add figma-bridge -- node /full/path/to/figma-mcp-bridge/server/dist/index.js`.

For **ChatGPT desktop / Codex** the settings look different. Go to **Settings → MCP servers → Add server → STDIO** and enter the command `node` with the path to `server/dist/index.js` as the argument, then press **Save** and **Restart**. Or add to `~/.codex/config.toml`:

```toml
[mcp_servers.figma-bridge]
command = 'node'
args = ['/full/path/to/figma-mcp-bridge/server/dist/index.js']
```

Then start a new chat: typing `/mcp` should list `figma-bridge`. The web version of ChatGPT cannot use local servers.

**On Windows** use the full path to `node.exe` if the app cannot find `node` (`where node` shows it), and write backslashes twice inside JSON (`C:\\Users\\...`). The bridge has not been tested on Windows yet.

**4. Add the plugin to Figma** (once). Nothing to build. In the Figma desktop app open any file, then `Plugins → Development → Import plugin from manifest…` and choose `plugin/manifest.json` from the downloaded folder.

**5. Quit your AI app completely and open it again** (on macOS: Cmd+Q, not just closing the window).

**6. Run the plugin** in Figma: `Plugins → Development → Figma MCP Bridge`. It should say **Connected**. Now ask your agent something like "what is selected in Figma?".

The plugin window opens collapsed on the first run; the arrow expands it. To work with several files, run the plugin in each of them.

<br>

### Already have an older version?

Ask your agent: "Update Figma MCP Bridge from https://github.com/kinnightt/figma-mcp-bridge following AGENTS.md, I already have an older copy." By hand: put the new version in its own folder, point your AI app's `figma-bridge` entry at it, quit the app, then in Figma remove the old plugin from the development list and import the new `plugin/manifest.json`. Delete the old folder once everything works.

<br>

### It says "Disconnected"

**"The server is running" simply means your AI app is open. "The server is not running" means it is closed.** The plugin connects by itself, so usually you just need to open your AI app. Check in this order:

**Never run commands or scripts by hand to make changes in Figma.** If the agent asks you to, the server is not added to your AI app: go back to step 3.

1. **Open your AI app.** Already open? Restart it completely and wait a few seconds. This is the fix most of the time.
2. Start a chat in the AI app and ask it to "list connected Figma files": some apps start MCP servers only when they are first needed.
3. Check that the server is in the app's MCP settings and is not marked as failed. Typical reasons: a wrong path, `npm run build` was not run, or the app cannot find `node` (use its full path, see `which node`).
4. Close other apps that run an old copy of figma-bridge, then repeat step 1.
5. Still stuck? Send your agent the exact text of the error.

<br>

<br>

## Let your agent read comments

Leave comments in Figma as usual, and the agent reads them itself: no more copying them into the chat. Works on the free plan too. You need a token (once):

1. In Figma click your name (top left) → **Settings → Security → Personal access tokens → Generate new token**.
2. Give it the permission **file_comments:read** (read-only comments) and copy the token. It is shown only once.
3. Open your AI app's MCP config and add the token next to the server. **Type it there yourself, never paste it into a chat:**

```json
{
  "mcpServers": {
    "figma-bridge": {
      "command": "node",
      "args": ["/full/path/to/figma-mcp-bridge/server/dist/index.js"],
      "env": { "FIGMA_TOKEN": "your-token" }
    }
  }
}
```

4. Quit your AI app completely and open it again.
5. In Figma press **Share → Copy link** and tell the agent: "read the comments in this file: <link>".

Figma allows about 5 comment requests per minute on free and view-only seats.

<br>

<br>

## What's new in this fork

- **3D perspective** for layers and frames
- **Auto layout by default**: no background rectangles
- **Far fewer round trips**: batches, whole trees and a screenshot in one call
- **Comments**: the agent reads them itself

<br>

### 1. 3D perspective (`set_3d`)
Supports Figma's beta API: `scene3d` (container perspective), `transform3d` (layer pose) and `transformOrigin` (pivot).

```json
{"tool":"set_3d","nodeIds":["1:2"],"transform3d":{"rotateY":30,"translateZ":40},"parentPerspective":800}
```

- `transform3d`: `translateZ`, `rotateX`, `rotateY`, `rotateZ`, `backfaceVisible`, `visible`. Omitted fields are kept, `null` removes the effect.
- `scene3d` (FRAME, COMPONENT, INSTANCE only): `perspective` in pixels (smaller = stronger, `-1` = off), `preserve3d`. `null` removes the scene.
- `transformOrigin`: a number = percent, `{unit:"PIXELS", value}` = pixels.
- `parentPerspective`: shortcut, sets perspective on each node's parent.
- In `build_tree`, nodes accept the same fields; they are applied after the children are created. `get_node` and snapshots return them when set.

<br>

### 2. Auto layout right in `create_frame`
A frame is created with its properties at once: `layoutMode` (`HORIZONTAL` | `VERTICAL` | `NONE`), `itemSpacing`, `paddingTop/Right/Bottom/Left`, `primaryAxisAlignItems`, `counterAxisAlignItems`, `primaryAxisSizingMode`, `counterAxisSizingMode`, `cornerRadius`, `clipsContent`, `constraints`.

The agent is told to build with auto layout and never to draw a separate rectangle as a background: the fill goes on the frame. The rules are sent to every AI app when it connects, and are also available as a skill in `skills/figma-bridge-design/` (for Claude Code, copy the folder to `~/.claude/skills/`). Ask for something else and the agent will do it your way.

<br>

### 3. `batch_execute`
Runs dozens of create/edit operations in a single request to the Figma sandbox:
```json
{
  "tool": "batch_execute",
  "params": {
    "operations": [
      { "tool": "create_frame", "params": { "name": "Card", "width": 400, "height": 300 } },
      { "tool": "create_text", "params": { "characters": "Hello", "fontSize": 24 } }
    ]
  }
}
```

<br>

### 4. `build_tree`: a nested tree in one call
Takes a tree `{ type, ...params, children: [...] }` where `type` is `FRAME`, `TEXT`, `RECTANGLE`, `ELLIPSE` or `LINE` (plus `COMPONENT` and `INSTANCE`, see 11) and the other fields are the parameters of the matching `create_*` tool. Any node may also set `layoutSizingHorizontal` / `layoutSizingVertical` (`FILL`, `HUG`, `FIXED`), applied after the node is added to its parent. Limit: 500 nodes per call.

<br>

### 5. References between operations in `batch_execute` (`as` and `$alias`)
An operation can be named with `as`; later operations substitute its result with `"$alias"` (the id) or `"$alias.field"` (any response field, e.g. `"$card.width"`):
```json
{
  "tool": "batch_execute",
  "params": {
    "operations": [
      { "tool": "create_frame", "as": "card", "params": { "name": "Card", "width": 400, "height": 300, "layoutMode": "VERTICAL" } },
      { "tool": "create_text", "params": { "parentId": "$card", "characters": "Hello", "fontSize": 24 } }
    ]
  }
}
```
- The batch stops at the first error and the response has `failedAtIndex`. Pass `continueOnError: true` to keep going.
- Created nodes are highlighted at the end (disable with `highlight: false`).

<br>

### 6. Screenshot in the response (`returnScreenshot`)
`build_tree`, `batch_execute`, `patch_nodes` and `get_design_context` accept `returnScreenshot: true` (or `{ nodeId, maxSide, topLevel }`) and return a small JPG of the result (long side up to 800 px) as a real image, not base64 text. The agent sees what it built without a separate `get_screenshot`. A failed screenshot never breaks the edit itself. `get_screenshot` also returns PNG/JPG as images now (SVG and PDF stay base64 text).

<br>

### 7. `find_nodes` (fast selector)
Finds a few layers by `name`, `type` and/or `query` (text content) without dumping the whole scene. With `type` it uses the native `findAllWithCriteria`; without it, it walks the tree and stops as soon as `limit` matches are found.

<br>

### 8. `get_slim_summary`
Returns the page skeleton (IDs, types, bounds, text, `childCount`) cut off at `depth`. About 50 times smaller than `get_document`, so it does not flood the LLM context.

<br>

### 9. `get_design_context`: read a design in one call
Takes `nodeIds` (selection or page by default), `depth`, `screenshot` and `includeLinks`. For each node it returns bounds, fills, strokes, typography, auto layout settings and a `links` block: applied style names (`fillStyle`, `textStyle`, ...), bound variables (`variables: { fills: "color/bg" }`) and, for instances, their component with current properties.

<br>

### 10. Comments (`get_comments`)
The Plugin API does not expose comments, so this tool calls the Figma REST API and works without the plugin running. It returns threads with replies and the `nodeId` of the layer a comment is pinned to (for a comment on empty canvas, only `canvasPosition`). Resolved threads are hidden unless `includeResolved: true`.

- Needs a personal access token with the `file_comments:read` scope in the server's `env`: `"FIGMA_TOKEN": "..."`. Put the token into the config yourself, never into a chat; it is sent only to `api.figma.com`.
- `fileUrl`: the link from Share > Copy link. A `fileKey` from `list_files` does not work here.
- On View/Collab seats and the free plan Figma allows about 5 requests per minute.

<br>

### 11. Components, variables and styles
- `create_component` (from existing frames via `nodeIds`, or empty), `create_component_set` (variants), `create_instance` (`componentId`/`componentKey`, `properties`, `textOverrides` by layer name).
- `create_variables`: a collection with modes and variables in one call (COLOR as hex, FLOAT, STRING, BOOLEAN, per-mode values, `aliasOf`). Calling it again updates instead of duplicating.
- `bind_variables`: bind a variable to `fills`/`strokes` or to a node field (`cornerRadius`, `itemSpacing`, `paddingLeft`, `width`, ...); `variable: null` unbinds.
- `create_styles` (PAINT, TEXT, EFFECT: from values or copied from a node with `fromNodeId`) and `apply_styles` (by id or exact style name).
- `build_tree` gained the `COMPONENT` and `INSTANCE` types and, on any node, `styles: { fill, stroke, text, effect }` and `variables: { fills: "color/bg", cornerRadius: "radius/md" }`. All of these also work inside `batch_execute`.

<br>

### 12. Prototype reactions (`set_reactions`)
The one tool ported from the original (v0.0.29) that this fork had no equivalent for: it sets prototype interactions on a node (click, hover, timer → navigate, overlay, back, URL, variables). It replaces all reactions of the node; the response has `previousReactions` so you can restore them. Example:

```json
{"nodeId":"1:2","reactions":[{"trigger":{"type":"ON_CLICK"},"actions":[{"type":"NODE","destinationId":"3:4","navigation":"NAVIGATE","transition":null}]}]}
```

The other new tools of the original (`apply_paint_style`, `create_component_from_node`, `combine_as_variants`) are deliberately not taken: this fork has `apply_styles`, `create_component` and `create_component_set`.

<br>

### 13. Advanced typography and two-colour text
- `letterSpacing`: tracking in percent or pixels (`-2` or `{"value": -2, "unit": "PERCENT"}`).
- `lineHeight`: e.g. `90`, `{"value": 90, "unit": "PERCENT"}` or `{"unit": "AUTO"}`.
- `constraints`: `{ horizontal: "CENTER", vertical: "CENTER" }`.
- `styledRuns`: per-character formatting inside one layer:
  ```json
  "styledRuns": [
    { "start": 0, "end": 20, "fillHex": "#808080" },
    { "start": 20, "end": 50, "fillHex": "#ffffff", "fontWeight": 700 }
  ]
  ```

<br>

### 14. Variable fonts
`create_text` and `set_text_properties` accept `fontWeight` (a number, e.g. `494`, `700`) and `variationSettings` (exact axes, e.g. `{"wght": 494, "wdth": 110, "slnt": 0}`). Loaded fonts are cached, which removes repeated `loadFontAsync` micro-freezes.

<br>

### 15. Light responses and performance switches
- **Hidden layers** (`visible: false`) are included in all trees: `get_document`, `get_selection`, `get_node`, `get_design_context`, `get_slim_summary`. Every node of `get_slim_summary` has a `visible` field; elsewhere it is in `styles.visible`. There is no option to turn this off.
- `patch_nodes` returns a compact snapshot by default (id, name, type, position, size, text). `returnSnapshot: "full"` gives the full one, `returnSnapshot: false` none.
- Two switches at the top of `plugin/src/main/code.ts`: `SKIP_INVISIBLE_INSTANCE_CHILDREN` (default `false`; `true` speeds up traversal of large files but hides invisible instance children from search) and `AUTO_HIGHLIGHT_ON_REQUEST` (highlight on every request, off by default). Figma toast notifications are removed entirely: errors are returned to the agent in the response anyway.
- If port 1994 is held by an outdated copy of the server, the new one works as a follower while the old one drops unknown parameters (`returnScreenshot`, `screenshot`, `includeLinks`). The new server notices this by the protocol version in `/ping` and adds a `WARNING` line to responses and to stderr (but see 16).

<br>

### 16. Handover of the port to a newer version
Before, if port 1994 was held by an old server (another window or client), the new one only printed a warning and new parameters were silently dropped. Now (protocol 3) the leader accepts `POST /handover` from a process with a newer protocol, yields the port, and the new process takes it over (about 3–5 seconds; the plugin reconnects by itself). The request is accepted only from this computer and not from a browser. Leaders of protocol 2 and older cannot do this: for them you still have to close the client by hand.

<br>

### 17. The server in this fork (`server/`)
Compared with the original:
- `create_frame` / `create_text` schemas let through the fields the plugin already supports (auto layout, variable fonts, `letterSpacing`, `lineHeight`, `leadingTrim`, `constraints`, `styledRuns`); the original silently dropped them;
- new tools `batch_execute`, `build_tree`, `patch_nodes`, `find_nodes`, `get_slim_summary`;
- `FIGMA_BRIDGE_TIMING=1` prints the time of each request (server → plugin → server) to stderr, so you can see whether time is spent inside the plugin.

<br>

### 18. Plugin sources
`plugin/src` is in the repository (taken from the original v0.0.25) and all our changes are ported into it. Build the plugin with `cd plugin && npm install && npm run build`; do not edit `plugin/dist/code.js` by hand. The type check (`npx tsc --noEmit -p .`) still reports errors in ported code that has no types; they do not affect the build.

<br>

<br>

## Available Tools

<details>
<summary><b>Show all tools</b></summary>

| Tool                           | Description                                                                                              |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `list_files`                   | List all connected Figma files (supports multi-file workflows)                                           |
| `get_document`                 | Get the current Figma page document tree                                                                 |
| `get_selection`                | Get the currently selected nodes in Figma                                                                |
| `get_node`                     | Get a specific Figma node by ID (colon format, e.g. `4029:12345`)                                        |
| `get_prototype_connections`    | Read prototype interactions on a node and its descendants                                                |
| `trace_prototype_flow`         | Trace prototype navigation between screens                                                               |
| `get_styles`                   | Get all local paint, text, effect, and grid styles                                                       |
| `get_metadata`                 | Get file name, pages, and current page info                                                              |
| `get_design_context`           | Get a depth-limited tree optimized for understanding design context                                      |
| `get_variable_defs`            | Get all variable collections, modes, and values (design tokens)                                          |
| `get_screenshot`               | Export nodes as PNG/SVG/JPG/PDF (base64-encoded)                                                         |
| `save_screenshots`             | Export and save screenshots directly to the local filesystem                                             |
| `get_motion_styles`            | List all available animation presets (beta)                                                              |
| `get_node_motion`              | Read a node's current animation styles and properties (beta)                                             |
| `apply_animation_style`        | Apply a preset animation style to a node (beta)                                                          |
| `remove_animation_style`       | Remove an applied animation style from a node (beta)                                                     |
| `apply_manual_keyframe_track`  | Apply a manual keyframe track to a node property (beta)                                                  |
| `remove_manual_keyframe_track` | Remove a manual keyframe track from a node property (beta)                                               |
| `set_timeline_duration`        | Set the duration of a timeline in seconds (beta)                                                         |
| `set_node_visibility`          | Show or hide specific nodes                                                                              |
| `set_text_content`             | Replace the contents of a text node (TEXT, FigJam sticky, or shape label)                                |
| `set_text_properties`          | Patch font, size, alignment, auto-resize, color, and bounds on text nodes/sublayers                      |
| `set_node_properties`          | Patch common node properties: name, position, size, visibility, opacity, corner radius (single or batch) |
| `set_solid_fill`               | Replace a node's fill or stroke with a single solid paint                                                |
| `set_gradient_fill`            | Replace a node's fill or stroke with a linear/radial/angular/diamond gradient                            |
| `set_effects`                  | Replace a node's effects list (drop/inner shadows, layer/background blurs)                               |
| `set_stroke_properties`        | Patch stroke weight, align, dash pattern, cap, and join                                                  |
| `set_auto_layout`              | Configure auto-layout direction, padding, gap, alignment, sizing, and wrap (not sections)                |
| `create_page`                  | Create a new page in the document, optionally switching to it                                            |
| `create_frame`                 | Create a new frame, optionally under a parent                                                            |
| `create_section`               | Create a section — a named, resizable container (Figma and FigJam)                                       |
| `create_text`                  | Create a new text node                                                                                   |
| `create_shape`                 | Create a rectangle, ellipse, or line                                                                     |
| `create_shape_with_text`       | Create a FigJam shape with its own text label (SHAPE_WITH_TEXT), incl. text fill                         |
| `create_image`                 | Create an image-backed rectangle from a local path, URL, or data URI                                     |
| `create_svg`                   | Import raw SVG markup or a workspace-local SVG file as editable vector layers                            |
| `create_sticky`                | Create a sticky note in FigJam                                                                           |
| `create_connector`             | Create a connector between two nodes in FigJam, with attachment anchors                                  |
| `import_html_layers`           | Bulk-import an html-figma layer tree (JSON) as frames, text, rectangles, and vectors                     |
| `duplicate_nodes`              | Duplicate nodes in place                                                                                 |
| `duplicate_with_offset`        | Duplicate nodes and move each duplicate by a fixed offset                                                |
| `fit_to_content`               | Resize a SECTION around its children with optional padding                                               |
| `distribute_horizontally`      | Space 3+ nodes with equal horizontal gaps (first/last stay fixed)                                        |
| `distribute_vertically`        | Space 3+ nodes with equal vertical gaps (first/last stay fixed)                                          |
| `align_to_grid`                | Snap node positions to a grid of the given size                                                          |
| `place_below`                  | Move a node below another with gap and start/center alignment                                            |
| `place_right_of`               | Move a node to the right of another with gap and start/center alignment                                  |
| `reparent_nodes`               | Move nodes into another parent                                                                           |
| `group_nodes`                  | Wrap a list of nodes (sharing a parent) in a new group                                                   |
| `ungroup_node`                 | Ungroup a group or frame — children move up to its parent                                                |
| `set_selection`                | Set the page selection to a list of node IDs (works in Dev Mode)                                         |
| `scroll_and_zoom_into_view`    | Frame the viewport around the given nodes (works in Dev Mode)                                            |
| `delete_nodes`                 | Delete nodes with explicit confirmation                                                                  |
| `run_script`                   | Run Plugin API JavaScript in the plugin sandbox (opt-in, see Editing Notes)                              |
| `get_slim_summary`             | Lightweight page skeleton (ids, types, bounds, text) cut at a given depth                                |
| `find_nodes`                   | Fast search for layers by name, type and/or text content                                                 |
| `get_comments`                 | Read comment threads via the Figma REST API (needs `FIGMA_TOKEN`)                                        |
| `batch_execute`                | Run many create/edit operations in one request, with `as` / `$alias` references                          |
| `patch_nodes`                  | Apply many property patches in one call, with a compact snapshot                                         |
| `build_tree`                   | Create a nested tree of frames, text, shapes, components and instances in one call                       |
| `create_component`             | Turn frames into components (or create an empty one)                                                     |
| `create_component_set`         | Combine components into a variant set                                                                    |
| `create_instance`              | Create an instance with properties and text overrides                                                    |
| `create_variables`             | Create or update a variable collection with modes and values                                             |
| `bind_variables`               | Bind variables to fills, strokes or node fields                                                          |
| `create_styles`                | Create paint, text or effect styles                                                                      |
| `apply_styles`                 | Apply styles to nodes by id or name                                                                      |
| `set_3d`                       | Set 3D transform, transform origin and scene perspective (beta API)                                      |
| `set_reactions`                | Set prototype reactions (interactions) on a node                                                         |

All tools accept an optional `fileKey` parameter when multiple Figma files are connected. Use `list_files` to discover connected files and their keys.

</details>

<br>

### Prototype Notes

<details>
<summary><b>Show notes</b></summary>

- Prototype tools are read-only and unavailable in FigJam. Set `includePrototype: true` on `get_node` to include the same interactions.
- Reactions are Figma's own trigger and action data, with destinations, variables, and modes resolved to names.
- Flow edges list their enclosing branch `conditions` from outermost to innermost (`null` marks an else branch).
- Observed `AFTER_TIMEOUT` values are in seconds (for example, `0.8` for 800 ms).

</details>

<br>

### Editing Notes

<details>
<summary><b>Show notes</b></summary>

- Edit tools work only when the plugin is opened in Figma's design editor (Dev Mode is read-only — they will return a clear error there).
- In **FigJam**, read tools plus the write tools (`set_text_content`, `set_text_properties`, `set_node_properties`, `set_solid_fill`, `create_text`, `create_shape`, `create_shape_with_text`, `create_sticky`, `create_connector`, `create_section`, `duplicate_nodes`, `duplicate_with_offset`, `fit_to_content`, `distribute_horizontally`, `distribute_vertically`, `align_to_grid`, `place_below`, `place_right_of`, `delete_nodes`, ...) are available. Auto-layout and motion/animation tools return a clear error in FigJam.
- `set_text_content` / `set_text_properties` edit a TEXT node's content directly, or the text sublayer of a FigJam STICKY / SHAPE_WITH_TEXT node. Alignment and auto-resize are TEXT-node-only — they return a clear error on stickies and shapes (x/y/width/height still apply to the containing node).
- `set_node_properties` accepts either `nodeId` or a `nodeIds` array to apply the same property changes to several nodes in one call.
- `set_auto_layout` targets frames; SECTION nodes have no auto-layout in Figma's API and return an explicit error.
- `fit_to_content` works on SECTION nodes only (Figma's API exposes no equivalent for other containers): it shifts children so their bounding box starts at `padding` and resizes the section to bbox + 2×padding.
- The current user must have permission to edit the target file.
- `delete_nodes` is intentionally gated behind `confirm: true`.
- `run_script` executes arbitrary JavaScript in the open file, so it is off unless the MCP server runs with `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1` (see [Enabling `run_script`](#enabling-run_script)). The code is the body of an async function with `figma` in scope, and its `return` value must be JSON-serializable. Code that calls `.remove()` is rejected unless `allowRemove: true` is passed; this guards against accidental deletions and is not a security boundary. The server stops waiting after 3 minutes, but a script stuck in a loop keeps the plugin busy until it is closed. Works in Figma and FigJam.
- Text edits automatically load the fonts currently used by the target text node before applying the new content.
- New text nodes default to `Inter Regular` unless a font is provided.
- `create_image` reads local paths relative to the MCP server working directory unless you pass an absolute path.
- `create_svg` accepts raw `<svg>` markup or a local SVG path inside the MCP server working directory. SVG payloads are limited to 2 MiB.
- `import_html_layers` takes a JSON file produced by [html-figma](https://github.com/sergcen/html-to-figma)'s browser `htmlToFigma()`. The path resolves relative to the MCP server working directory and must stay inside it, even when absolute. Everything lands inside one wrapper frame, and the response reports `layerCount` against `expectedLayerCount` so partial imports are visible.
- `create_page` returns the new page's ID — pass it as `parentId` to `create_frame` / `create_text` / `create_shape` / `create_image` to author content on that page without switching the editor.

</details>

<br>

### Enabling `run_script`

`run_script` is off by default. To turn it on, add `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT` to the server's `env` in your MCP configuration and restart your AI tool:

```json
{
  "figma-bridge": {
    "command": "node",
    "args": ["/path/to/figma-mcp-bridge/server/dist/index.js"],
    "env": {
      "FIGMA_BRIDGE_ENABLE_RUN_SCRIPT": "1"
    }
  }
}
```

If several AI tools run the bridge at the same time, set the variable in each of their configurations. Only one bridge process talks to Figma at a time, and it rejects `run_script` unless it was started with the variable.

<br>

### What You Can Build

With the write surface of this fork an agent can build whole screens and small design systems: nested layouts with auto layout, text with variable fonts and per-run styling, components with variants and instances, variables bound to fills and sizes, shared styles, 3D perspective and prototype links, and it can check the result with a screenshot in the same response. Vector boolean operations are not supported yet.

<br>

<br>

## Local development

Requirements: Node.js 18+ and npm.

#### 1. Clone this repository

```bash
git clone https://github.com/kinnightt/figma-mcp-bridge.git
cd figma-mcp-bridge
```

#### 2. Build the server

```bash
cd server && npm install && npm run build
```

#### 3. Build the plugin

```bash
cd plugin && npm install && npm run build
```

`plugin/dist/` is committed, so you can also import the plugin without building it.

#### 4. Add the MCP server to your favourite AI tool

```json
{
  "figma-bridge": {
    "command": "node",
    "args": ["/path/to/figma-mcp-bridge/server/dist/index.js"]
  }
}
```

Restart the AI tool after changing the configuration.

<br>

<br>

## Structure

<details>
<summary><b>Show folder structure</b></summary>

```
figma-mcp-bridge/
├── plugin/
│   ├── manifest.json
│   ├── src/
│   │   ├── main/        # plugin code running in Figma (code.ts, serializer.ts, prototype.ts)
│   │   ├── ui/          # plugin window (React)
│   │   └── html-figma/  # HTML-to-Figma layer import
│   └── dist/            # built plugin (npm run build)
└── server/
    └── src/
        ├── index.ts      # Entry point
        ├── bridge.ts     # WebSocket bridge to Figma plugin
        ├── leader.ts     # Leader: HTTP server + bridge
        ├── follower.ts   # Follower: proxies to leader via HTTP
        ├── node.ts       # Dynamic leader/follower role switching
        ├── election.ts   # Leader election, health monitoring, handover
        ├── tools.ts      # MCP tool definitions
        ├── schema.ts     # Input schemas and validation
        ├── comments.ts   # get_comments (Figma REST API)
        └── types.ts      # Shared types
```

</details>

<br>

<br>

## How it works

There are two main components to the Figma MCP Bridge:

<br>

### 1. The Figma Plugin

The Figma plugin is the user interface for the Figma MCP Bridge. You run this inside the Figma file you want to use the MCP server for, and its responsible for getting you all the information you need.

<br>

### 2. The MCP Server

The MCP server is the core of the Figma MCP Bridge. It maintains a registry of WebSocket connections keyed by `fileKey`, so multiple Figma files can be connected simultaneously. The server is responsible for:

- Handling WebSocket connections from one or more Figma plugin instances
- Routing tool calls to the correct file based on `fileKey`
- Forwarding responses back to the AI client
- Handling leader election (as we can have only one WS connection to an MCP server at a time)

The leader listens on `127.0.0.1` only. Its endpoints have no authentication, so other machines on the network must not reach them. If the plugin runs on another host (for example, the MCP server runs in a VM or a container), set `FIGMA_BRIDGE_HOST=0.0.0.0` (or `::`) in the MCP server environment. Use this only on a network that you trust.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           FIGMA (Desktop app)                               │
│  ┌───────────────────────────────────────────────────────────────────────┐  │
│  │                         Figma Plugin                                  │  │
│  │                    (TypeScript/React)                                 │  │
│  └───────────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────────┘
                                      │
                                      │ WebSocket
                                      │ (ws://localhost:1994/ws)
                                      ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                          PRIMARY MCP SERVER                                 │
│                         (Leader on :1994)                                   │
│  ┌─────────────────────────────────────────────────────────────────────┐    │
│  │  Bridge                                    Endpoints:               │    │
│  │  • Manages WebSocket conn                  • /ws    (plugin)        │    │
│  │  • Forwards requests to plugin             • /ping  (health)        │    │
│  │  • Routes responses back                   • /rpc   (followers)     │    │
│  └─────────────────────────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────────────────────────┘
                           ▲                              ▲
                           │ HTTP /rpc                    │ HTTP /rpc
                           │ POST requests                │ POST requests
                           │                              │
         ┌─────────────────┴───────────┐    ┌─────────────┴───────────────┐
         │    FOLLOWER MCP SERVER 1    │    │    FOLLOWER MCP SERVER 2    │
         │                             │    │                             │
         │  • Pings leader /ping       │    │  • Pings leader /ping       │
         │  • Forwards tool calls      │    │  • Forwards tool calls      │
         │    via HTTP /rpc            │    │    via HTTP /rpc            │
         │  • If leader dies →         │    │  • If leader dies →         │
         │    attempts takeover        │    │    attempts takeover        │
         └─────────────────────────────┘    └─────────────────────────────┘
                    ▲                                      ▲
                    │                                      │
                    │ MCP Protocol                         │ MCP Protocol
                    │ (stdio)                              │ (stdio)
                    ▼                                      ▼
         ┌─────────────────────────────┐    ┌─────────────────────────────┐
         │      AI Tool / IDE 1        │    │      AI Tool / IDE 2        │
         │      (e.g., Cursor)         │    │      (e.g., Cursor)         │
         └─────────────────────────────┘    └─────────────────────────────┘
```

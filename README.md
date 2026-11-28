# bb-plugin-team-relay

Browse, search, and edit shared [Team Relay](https://entire.vc/team-relay/) Markdown vaults beside your BB threads with native agent tools and CLI.

Requires BB 0.50.1 or newer.

## Install

Run on any machine with the `bb` CLI connected to your BB server:

```bash
bb plugin install git:https://github.com/entire-vc/bb-plugin-team-relay.git@v0.1.0
```

The BB server clones the tagged release, installs its runtime dependencies, and builds the plugin itself, so you need no local checkout and no `npm ci`. Use the HTTPS URL: BB does not accept `git:ssh://` sources.

To receive later `0.1.x` fixes with `bb plugin update team-relay`, install the range instead of the exact tag:

```bash
bb plugin install git:https://github.com/entire-vc/bb-plugin-team-relay.git@^0.1.0
```

Then open **Team Relay** in the BB sidebar and choose **Connect with browser**, or run `bb relay login`.

### Install from source

BB builds a `path:` plugin from the server's own filesystem. Run these on the machine that hosts the BB server, not where you type `bb`:

```bash
# on the BB server machine
git clone https://github.com/entire-vc/bb-plugin-team-relay.git
cd bb-plugin-team-relay
npm ci
bb plugin install "path:$(pwd)"
```

Typical errors when this is skipped: `no readable package.json` (the path does not exist on the server machine) or a bundle build failure (missing `node_modules`).

### Update and remove

```bash
bb plugin outdated
bb plugin update team-relay
bb plugin remove team-relay
```

`bb plugin remove` also deletes the plugin's settings and secrets, including the stored agent key.

## UI Surfaces

- **Team Relay** in the BB sidebar:
  - **Connect with browser**: approve the connection on the Team Relay site. The server is `https://cp.tr.entire.vc`, `https://cp.teamrelay.ru`, or a custom URL; an agent key can be pasted by hand instead.
  - Connection status with **Disconnect**, which revokes the key on the server when it is reachable and clears local data.
  - Share selector that shows and changes the share used by the current BB project.
  - Search, folder tree, **New note**, and **Sync**.
  - Markdown preview and editor. If the note changed on the server after you opened it, you choose to reload it or overwrite it.
  - **Copy Web Share URL** and **Open in Thread**.
  - Empty and offline states.
- **Vault** tab in a thread:
  - Notes attached to the thread.
  - Search in the project's share.
  - Note preview without leaving the chat, and **Attach to thread**.
- **Save to Team Relay** message action: saves a reply or the selected text to a share and path you choose, suggests a file name, and records the source thread in the note's frontmatter.
- Approval cards: when an agent write needs approval under `writeApprovalMode`, and before any delete, BB shows the share, path, operation, size change, and a diff preview with **Approve** and **Reject**.
- Command palette: `Team Relay: Search vault`, `Team Relay: Save note`, `Team Relay: Sync index`.

## Settings

- `cpUrl` — Team Relay Control Plane URL (default: `https://cp.tr.entire.vc`; RU: `https://cp.teamrelay.ru`)
- `agentKey` (`secret: true`) — Team Relay agent key (`tr_agent_...`, sent via `X-Agent-Key`, never exposed to RPC/UI/SQLite/logs)
- `shareKeys` (`secret: true`) — optional per-share key map (`shareRef:key` pairs separated by commas or newlines)
- `defaultShareId` — optional default share UUID or web slug
- `writeApprovalMode` — `ask-on-overwrite` (default) | `always-ask` | `allow` (deletions always require confirmation)
- `syncIntervalSeconds` — background sync interval in seconds (default: `120`, min: `30`)

## Agent Tools & Skill

Bundled skill: `skills/team-relay/SKILL.md`.

- `tr_list_shares`
- `tr_list_files`
- `tr_search`
- `tr_read_file`
- `tr_upsert_file`
- `tr_delete_file`

## CLI (`bb relay`)

```bash
bb relay login [--cp-url <url>] [--no-wait] [--session <id>] [--json]
bb relay logout [--json]
bb relay status [--json]
bb relay shares [--refresh] [--json]
bb relay ls [share] [--prefix <dir>] [--refresh] [--json]
bb relay search <query> [--share <id>] [--limit <n>] [--json]
bb relay read <path> [--share <id>] [--json]
bb relay write <path> (--file <local> | --content <text> | --stdin) [--share <id>] [--expected-sha256 <sha>] [--json]
bb relay sync [--share <id>] [--json]
```

## Icons

The Team Relay brand mark (`assets/icon.svg`) is the plugin icon (`bb.branding.icon`). The same file, unchanged, is declared as the glyph `team-relay/logo` under `bb.branding.experimental_icons`. It marks the sidebar entry, the thread **Vault** tab, panel titles, and the **Save to Team Relay** message action. Other buttons, such as **Sync**, use BB's stock glyphs.

The mark is a monochrome SVG drawn with `currentColor`, so it follows light and dark themes. `experimental_icons` is an experimental BB API: the plugin pins `@get-bb/plugin-sdk` 0.6.157 and `engines.bb >=0.50.1`.

## Development & Verification

Use Node 22 LTS for `better-sqlite3` prebuilds (tests only; the plugin itself has no native runtime dependencies):

```bash
npm ci --include=dev
npm run typecheck
npm test
bb plugin build .
```

The build emits `dist/server.js`, `dist/app.js`, and `dist/app.css`.

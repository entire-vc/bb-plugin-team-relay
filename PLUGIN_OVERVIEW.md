Work with shared Team Relay Markdown notes directly inside BB without a local MCP server or manual folder sync. Bind each BB project to a Team Relay share so you and your agents read and update the same vault in context.

## What you get

- **Team Relay vault panel:** Connect in one click with **Connect with browser** (Device Authorization Flow with `cp.tr.entire.vc`, `cp.teamrelay.ru`, or custom Control Plane presets, plus a manual Agent Key fallback and **Disconnect**), switch shares, bind a share and optional default folder to a BB project, search cached paths and snippets, browse the folder tree, create or delete notes, edit Markdown with preview, check `sha256` and `updated_at` write conflicts, copy Web Share URLs, and launch a thread from any note.
- **Thread Vault tab:** View notes linked to the active thread, search the project share, read notes inline without leaving chat, and attach notes to thread metadata.
- **Save to Team Relay message action:** Save an assistant reply or highlighted selection into a share with an auto-suggested path and `source_bb_thread` YAML frontmatter.
- **Write and delete approval cards:** Review target share, path, size delta, and diff preview before an agent overwrites or deletes a note.
- **Command palette actions:** Run `Team Relay: Search vault`, `Team Relay: Save note`, and `Team Relay: Sync index` from anywhere in BB.
- **Native agent tools and CLI:** Exposes `tr_list_shares`, `tr_list_files`, `tr_search`, `tr_read_file`, `tr_upsert_file`, `tr_delete_file`, the bundled `team-relay` skill, and `bb relay` (`login`, `logout`, `status`, `shares`, `ls`, `search`, `read`, `write`, `sync`).

## How it works

The plugin talks directly to the Team Relay Control Plane REST API and keeps a local SQLite index with FTS5 search per BB installation. Background sync refreshes shares and file indexes on a configurable interval and publishes live updates to open UI surfaces. Conditional `If-Match` and `If-None-Match` headers guard writes and deletes against concurrent edits.

## Requirements

- A Team Relay Control Plane endpoint (default `https://cp.tr.entire.vc` or a self-hosted instance).
- A Team Relay account authorized via **Connect with browser** or `bb relay login` (or a manual `tr_agent_...` key configured in plugin settings), stored as a BB secret and never exposed to the browser bundle, SQLite cache, or logs.
- Text notes up to 1 MiB per file.

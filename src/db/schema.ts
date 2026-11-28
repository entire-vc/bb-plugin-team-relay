import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  normalizePrefix,
  normalizeRelativePath,
  validateShareRef,
  type TrFileIndexItem,
  type TrShareSummary,
} from "../client/tr-api";

export type PluginDatabase = ReturnType<BbPluginApi["storage"]["database"]>;

export interface ProjectBindingRow {
  bbProjectId: string;
  shareId: string;
  shareName: string | null;
  defaultFolder: string;
  updatedAt: number;
}

export interface CachedShareRow {
  shareId: string;
  name: string;
  slug: string | null;
  webUrl: string | null;
  rawJson: string | null;
  syncedAt: number;
}

export interface CachedFileRow {
  shareId: string;
  path: string;
  size: number;
  sha256: string | null;
  updatedAt: string | null;
  snippet: string | null;
}

export interface CachedSearchHit {
  shareId: string;
  path: string;
  size: number;
  sha256: string | null;
  updatedAt: string | null;
  snippet: string | null;
}

export const SCHEMA_MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS tr_project_bindings (
    bb_project_id TEXT PRIMARY KEY,
    share_id TEXT NOT NULL,
    share_name TEXT,
    default_folder TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tr_shares_cache (
    share_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT,
    web_url TEXT,
    raw_json TEXT,
    synced_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tr_files_cache (
    share_id TEXT NOT NULL,
    path TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT,
    updated_at TEXT,
    snippet TEXT,
    PRIMARY KEY (share_id, path)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tr_files_cache_share_path
    ON tr_files_cache (share_id, path)`,
];

const MAX_SNIPPET_CHARS = 500;

export function makeSnippet(content: string): string {
  const collapsed = content.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= MAX_SNIPPET_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_SNIPPET_CHARS - 1)}…`;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/gu, (char) => `\\${char}`);
}

function buildFtsQuery(rawQuery: string): string | null {
  const tokens = rawQuery.match(/[\p{L}\p{N}_-]+/gu);
  if (!tokens || tokens.length === 0) return null;
  return tokens
    .slice(0, 12)
    .map((token) => `"${token.replace(/"/gu, "")}"*`)
    .join(" AND ");
}

export class TrCacheStore {
  private readonly db: PluginDatabase;
  readonly ftsEnabled: boolean;

  constructor(bb: BbPluginApi, db: PluginDatabase) {
    this.db = db;
    bb.storage.migrate(db, SCHEMA_MIGRATIONS);

    let ftsReady = false;
    try {
      db.exec(
        `CREATE VIRTUAL TABLE IF NOT EXISTS tr_files_fts USING fts5(
          share_id UNINDEXED,
          path,
          snippet,
          tokenize='unicode61'
        )`,
      );
      ftsReady = true;
    } catch {
      ftsReady = false;
    }
    this.ftsEnabled = ftsReady;
  }

  // --- Project bindings ----------------------------------------------------

  getProjectBinding(bbProjectId: string): ProjectBindingRow | null {
    const row = this.db
      .prepare(
        `SELECT bb_project_id, share_id, share_name, default_folder, updated_at
         FROM tr_project_bindings
         WHERE bb_project_id = ?`,
      )
      .get(bbProjectId) as
      | {
          bb_project_id: string;
          share_id: string;
          share_name: string | null;
          default_folder: string;
          updated_at: number;
        }
      | undefined;

    if (!row) return null;
    return {
      bbProjectId: row.bb_project_id,
      shareId: row.share_id,
      shareName: row.share_name,
      defaultFolder: row.default_folder,
      updatedAt: row.updated_at,
    };
  }

  setProjectBinding(params: {
    bbProjectId: string;
    shareId: string;
    shareName?: string | null;
    defaultFolder?: string;
    now?: number;
  }): ProjectBindingRow {
    const shareId = validateShareRef(params.shareId);
    const defaultFolder = normalizePrefix(params.defaultFolder ?? "");
    const updatedAt = params.now ?? Date.now();
    const shareName = params.shareName ?? this.getCachedShare(shareId)?.name ?? null;

    this.db
      .prepare(
        `INSERT INTO tr_project_bindings (bb_project_id, share_id, share_name, default_folder, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(bb_project_id) DO UPDATE SET
           share_id = excluded.share_id,
           share_name = excluded.share_name,
           default_folder = excluded.default_folder,
           updated_at = excluded.updated_at`,
      )
      .run(params.bbProjectId, shareId, shareName, defaultFolder, updatedAt);

    return {
      bbProjectId: params.bbProjectId,
      shareId,
      shareName,
      defaultFolder,
      updatedAt,
    };
  }

  // --- Shares cache --------------------------------------------------------

  listCachedShares(): CachedShareRow[] {
    const rows = this.db
      .prepare(
        `SELECT share_id, name, slug, web_url, raw_json, synced_at
         FROM tr_shares_cache
         ORDER BY name ASC, share_id ASC`,
      )
      .all() as Array<{
      share_id: string;
      name: string;
      slug: string | null;
      web_url: string | null;
      raw_json: string | null;
      synced_at: number;
    }>;

    return rows.map((row) => ({
      shareId: row.share_id,
      name: row.name,
      slug: row.slug,
      webUrl: row.web_url,
      rawJson: row.raw_json,
      syncedAt: row.synced_at,
    }));
  }

  getCachedShare(shareId: string): CachedShareRow | null {
    const row = this.db
      .prepare(
        `SELECT share_id, name, slug, web_url, raw_json, synced_at
         FROM tr_shares_cache
         WHERE share_id = ?`,
      )
      .get(shareId) as
      | {
          share_id: string;
          name: string;
          slug: string | null;
          web_url: string | null;
          raw_json: string | null;
          synced_at: number;
        }
      | undefined;

    if (!row) return null;
    return {
      shareId: row.share_id,
      name: row.name,
      slug: row.slug,
      webUrl: row.web_url,
      rawJson: row.raw_json,
      syncedAt: row.synced_at,
    };
  }

  replaceShares(shares: readonly TrShareSummary[], syncedAt: number): { changed: boolean } {
    const existing = this.listCachedShares();
    const prevKey = existing
      .map((s) => `${s.shareId}|${s.name}|${s.slug ?? ""}|${s.webUrl ?? ""}`)
      .sort()
      .join("\n");
    const nextKey = shares
      .map((s) => `${s.shareId}|${s.name}|${s.slug ?? ""}|${s.webUrl ?? ""}`)
      .sort()
      .join("\n");
    const changed = prevKey !== nextKey;

    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM tr_shares_cache").run();
      const insert = this.db.prepare(
        `INSERT INTO tr_shares_cache (share_id, name, slug, web_url, raw_json, synced_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const share of shares) {
        const safeRaw = JSON.stringify({
          shareId: share.shareId,
          name: share.name,
          kind: share.kind,
          slug: share.slug,
          webUrl: share.webUrl,
          visibility: share.visibility,
          scopes: share.scopes,
          fileCount: share.fileCount,
        });
        insert.run(
          share.shareId,
          share.name,
          share.slug,
          share.webUrl,
          safeRaw,
          syncedAt,
        );
      }
    });
    tx();

    return { changed };
  }

  clearCache(): void {
    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM tr_shares_cache").run();
      this.db.prepare("DELETE FROM tr_files_cache").run();
      if (this.ftsEnabled) {
        this.db.prepare("DELETE FROM tr_files_fts").run();
      }
    });
    tx();
  }

  // --- Files cache & search ------------------------------------------------

  listCachedFiles(shareId: string, prefix?: string): CachedFileRow[] {
    const cleanShare = validateShareRef(shareId);
    const cleanPrefix = normalizePrefix(prefix);
    const rows = this.db
      .prepare(
        `SELECT share_id, path, size, sha256, updated_at, snippet
         FROM tr_files_cache
         WHERE share_id = ?
         ORDER BY path ASC`,
      )
      .all(cleanShare) as Array<{
      share_id: string;
      path: string;
      size: number;
      sha256: string | null;
      updated_at: string | null;
      snippet: string | null;
    }>;

    const mapped = rows.map((row) => ({
      shareId: row.share_id,
      path: row.path,
      size: row.size,
      sha256: row.sha256,
      updatedAt: row.updated_at,
      snippet: row.snippet,
    }));

    if (!cleanPrefix) return mapped;
    return mapped.filter(
      (item) => item.path === cleanPrefix || item.path.startsWith(`${cleanPrefix}/`),
    );
  }

  getCachedFile(shareId: string, rawPath: string): CachedFileRow | null {
    const cleanShare = validateShareRef(shareId);
    const cleanPath = normalizeRelativePath(rawPath);
    const row = this.db
      .prepare(
        `SELECT share_id, path, size, sha256, updated_at, snippet
         FROM tr_files_cache
         WHERE share_id = ? AND path = ?`,
      )
      .get(cleanShare, cleanPath) as
      | {
          share_id: string;
          path: string;
          size: number;
          sha256: string | null;
          updated_at: string | null;
          snippet: string | null;
        }
      | undefined;

    if (!row) return null;
    return {
      shareId: row.share_id,
      path: row.path,
      size: row.size,
      sha256: row.sha256,
      updatedAt: row.updated_at,
      snippet: row.snippet,
    };
  }

  countCachedFiles(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM tr_files_cache")
      .get() as { count: number };
    return row.count;
  }

  replaceShareFiles(shareId: string, items: readonly TrFileIndexItem[]): { changed: boolean } {
    const cleanShare = validateShareRef(shareId);
    const existingRows = this.listCachedFiles(cleanShare);
    const existingMap = new Map<string, CachedFileRow>();
    for (const row of existingRows) {
      existingMap.set(row.path, row);
    }

    let changed = existingRows.length !== items.length;
    if (!changed) {
      for (const item of items) {
        const prev = existingMap.get(item.path);
        if (
          !prev ||
          prev.sha256 !== item.sha256 ||
          prev.size !== item.size ||
          prev.updatedAt !== item.updatedAt
        ) {
          changed = true;
          break;
        }
      }
    }

    if (!changed) {
      return { changed: false };
    }

    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM tr_files_cache WHERE share_id = ?").run(cleanShare);
      if (this.ftsEnabled) {
        this.db.prepare("DELETE FROM tr_files_fts WHERE share_id = ?").run(cleanShare);
      }

      const insertCache = this.db.prepare(
        `INSERT INTO tr_files_cache (share_id, path, size, sha256, updated_at, snippet)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      const insertFts = this.ftsEnabled
        ? this.db.prepare(
            `INSERT INTO tr_files_fts (share_id, path, snippet)
             VALUES (?, ?, ?)`,
          )
        : null;

      for (const item of items) {
        const prev = existingMap.get(item.path);
        const preservedSnippet =
          prev && prev.sha256 === item.sha256 ? prev.snippet : null;
        insertCache.run(
          cleanShare,
          item.path,
          item.size,
          item.sha256,
          item.updatedAt,
          preservedSnippet,
        );
        if (insertFts) {
          insertFts.run(cleanShare, item.path, preservedSnippet ?? "");
        }
      }
    });
    tx();

    return { changed: true };
  }

  upsertCachedFile(params: {
    shareId: string;
    path: string;
    size: number;
    sha256: string | null;
    updatedAt: string | null;
    content?: string;
  }): void {
    const cleanShare = validateShareRef(params.shareId);
    const cleanPath = normalizeRelativePath(params.path);
    const prev = this.getCachedFile(cleanShare, cleanPath);
    const snippet =
      params.content !== undefined
        ? makeSnippet(params.content)
        : prev?.sha256 === params.sha256
          ? (prev?.snippet ?? null)
          : null;

    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO tr_files_cache (share_id, path, size, sha256, updated_at, snippet)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(share_id, path) DO UPDATE SET
             size = excluded.size,
             sha256 = excluded.sha256,
             updated_at = excluded.updated_at,
             snippet = excluded.snippet`,
        )
        .run(
          cleanShare,
          cleanPath,
          params.size,
          params.sha256,
          params.updatedAt,
          snippet,
        );

      if (this.ftsEnabled) {
        this.db
          .prepare("DELETE FROM tr_files_fts WHERE share_id = ? AND path = ?")
          .run(cleanShare, cleanPath);
        this.db
          .prepare("INSERT INTO tr_files_fts (share_id, path, snippet) VALUES (?, ?, ?)")
          .run(cleanShare, cleanPath, snippet ?? "");
      }
    });
    tx();
  }

  deleteCachedFile(shareId: string, rawPath: string): boolean {
    const cleanShare = validateShareRef(shareId);
    const cleanPath = normalizeRelativePath(rawPath);
    let removed = false;
    const tx = this.db.transaction(() => {
      const info = this.db
        .prepare("DELETE FROM tr_files_cache WHERE share_id = ? AND path = ?")
        .run(cleanShare, cleanPath);
      removed = info.changes > 0;
      if (this.ftsEnabled) {
        this.db
          .prepare("DELETE FROM tr_files_fts WHERE share_id = ? AND path = ?")
          .run(cleanShare, cleanPath);
      }
    });
    tx();
    return removed;
  }

  searchFiles(query: string, shareId?: string, limit = 20): CachedSearchHit[] {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const cappedLimit = Math.min(Math.max(Math.trunc(limit) || 20, 1), 100);
    const cleanShare = shareId ? validateShareRef(shareId) : undefined;

    const results: CachedSearchHit[] = [];
    const seen = new Set<string>();

    if (this.ftsEnabled) {
      const ftsExpr = buildFtsQuery(trimmed);
      if (ftsExpr) {
        try {
          const sql = cleanShare
            ? `SELECT c.share_id, c.path, c.size, c.sha256, c.updated_at, c.snippet
               FROM tr_files_fts f
               JOIN tr_files_cache c ON c.share_id = f.share_id AND c.path = f.path
               WHERE tr_files_fts MATCH ? AND f.share_id = ?
               ORDER BY bm25(tr_files_fts), c.path ASC
               LIMIT ?`
            : `SELECT c.share_id, c.path, c.size, c.sha256, c.updated_at, c.snippet
               FROM tr_files_fts f
               JOIN tr_files_cache c ON c.share_id = f.share_id AND c.path = f.path
               WHERE tr_files_fts MATCH ?
               ORDER BY bm25(tr_files_fts), c.path ASC
               LIMIT ?`;
          const rows = (
            cleanShare
              ? this.db.prepare(sql).all(ftsExpr, cleanShare, cappedLimit)
              : this.db.prepare(sql).all(ftsExpr, cappedLimit)
          ) as Array<{
            share_id: string;
            path: string;
            size: number;
            sha256: string | null;
            updated_at: string | null;
            snippet: string | null;
          }>;

          for (const row of rows) {
            const key = `${row.share_id}\0${row.path}`;
            if (seen.has(key)) continue;
            seen.add(key);
            results.push({
              shareId: row.share_id,
              path: row.path,
              size: row.size,
              sha256: row.sha256,
              updatedAt: row.updated_at,
              snippet: row.snippet,
            });
          }
        } catch {
          // Fall through to LIKE fallback on malformed FTS syntax.
        }
      }
    }

    if (results.length < cappedLimit) {
      const pattern = `%${escapeLike(trimmed.toLowerCase())}%`;
      const remaining = cappedLimit - results.length;
      const likeSql = cleanShare
        ? `SELECT share_id, path, size, sha256, updated_at, snippet
           FROM tr_files_cache
           WHERE share_id = ?
             AND (LOWER(path) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(snippet, '')) LIKE ? ESCAPE '\\')
           ORDER BY path ASC
           LIMIT ?`
        : `SELECT share_id, path, size, sha256, updated_at, snippet
           FROM tr_files_cache
           WHERE LOWER(path) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(snippet, '')) LIKE ? ESCAPE '\\'
           ORDER BY path ASC
           LIMIT ?`;
      const rows = (
        cleanShare
          ? this.db.prepare(likeSql).all(cleanShare, pattern, pattern, remaining + seen.size)
          : this.db.prepare(likeSql).all(pattern, pattern, remaining + seen.size)
      ) as Array<{
        share_id: string;
        path: string;
        size: number;
        sha256: string | null;
        updated_at: string | null;
        snippet: string | null;
      }>;

      for (const row of rows) {
        if (results.length >= cappedLimit) break;
        const key = `${row.share_id}\0${row.path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({
          shareId: row.share_id,
          path: row.path,
          size: row.size,
          sha256: row.sha256,
          updatedAt: row.updated_at,
          snippet: row.snippet,
        });
      }
    }

    return results;
  }
}

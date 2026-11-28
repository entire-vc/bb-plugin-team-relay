import type { TrFileDto } from "../contracts";

export interface VaultFolderNode {
  kind: "folder";
  name: string;
  path: string;
  children: VaultTreeNode[];
}

export interface VaultFileNode {
  kind: "file";
  name: string;
  path: string;
  file: TrFileDto;
}

export type VaultTreeNode = VaultFolderNode | VaultFileNode;

/**
 * Convert a flat list of relative vault file paths into a sorted folder/file tree
 * (folders first, then files, both alphabetically).
 */
export function buildVaultTree(files: readonly TrFileDto[]): VaultTreeNode[] {
  const root: VaultFolderNode = {
    kind: "folder",
    name: "",
    path: "",
    children: [],
  };

  const folderMap = new Map<string, VaultFolderNode>();
  folderMap.set("", root);

  for (const file of files) {
    const segments = file.path.split("/").filter(Boolean);
    if (segments.length === 0) continue;

    let parent = root;
    let currentPath = "";
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i]!;
      currentPath = currentPath ? `${currentPath}/${seg}` : seg;
      let folder = folderMap.get(currentPath);
      if (!folder) {
        folder = {
          kind: "folder",
          name: seg,
          path: currentPath,
          children: [],
        };
        folderMap.set(currentPath, folder);
        parent.children.push(folder);
      }
      parent = folder;
    }

    const fileName = segments[segments.length - 1]!;
    parent.children.push({
      kind: "file",
      name: fileName,
      path: file.path,
      file,
    });
  }

  const sortNodes = (nodes: VaultTreeNode[]): void => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) {
        return a.kind === "folder" ? -1 : 1;
      }
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    });
    for (const node of nodes) {
      if (node.kind === "folder") {
        sortNodes(node.children);
      }
    }
  };

  sortNodes(root.children);
  return root.children;
}

/**
 * Decode a navPanel `subPath` (`<shareId>/<relative/note/path>`), where each segment
 * arrives percent-encoded from BB's route matcher.
 */
export function decodeNavSubPath(subPath: string): {
  shareId: string | null;
  path: string | null;
} {
  const trimmed = subPath.replace(/^\/+|\/+$/gu, "");
  if (!trimmed) return { shareId: null, path: null };

  const segments: string[] = [];
  for (const raw of trimmed.split("/")) {
    if (!raw) continue;
    try {
      segments.push(decodeURIComponent(raw));
    } catch {
      segments.push(raw);
    }
  }
  if (segments.length === 0) return { shareId: null, path: null };

  const shareId = segments[0] ?? null;
  const noteSegments = segments.slice(1);
  if (noteSegments.length === 0) {
    return { shareId, path: null };
  }
  return {
    shareId,
    path: noteSegments.join("/"),
  };
}

/**
 * Build an unencoded `subPath` suitable for `useBbNavigate().toPluginPanel("team-relay", { subPath })`.
 */
export function encodeNavSubPath(shareId: string, path?: string | null): string {
  const cleanShare = shareId.trim();
  if (!cleanShare) return "";
  if (!path || !path.trim()) return cleanShare;
  return `${cleanShare}/${path.replace(/^\/+|\/+$/gu, "")}`;
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u;

/**
 * Client-side validation mirroring server path rules so users get instant feedback.
 */
export function validateClientRelativePath(rawPath: string): string | null {
  const value = rawPath.trim();
  if (!value) return "Enter a relative note path (for example notes/summary.md).";
  if (value.length > 1024) return "Path exceeds maximum length (1024 characters).";
  if (CONTROL_CHAR_RE.test(value)) return "Path cannot contain control characters.";
  if (value.includes("\\")) return "Use forward slashes ('/') instead of backslashes.";
  if (value.startsWith("/")) return "Path must be relative (no leading '/').";
  if (value.endsWith("/")) return "Path must end with a filename, not '/'.";
  for (const seg of value.split("/")) {
    if (seg === "" || seg === "." || seg === "..") {
      return "Path cannot contain empty segments, '.', or '..'.";
    }
  }
  return null;
}

export function normalizeDefaultFolder(raw: string): string {
  return raw
    .trim()
    .replace(/^\/+|\/+$/gu, "")
    .replace(/\/+/gu, "/");
}

function slugifyTitle(raw: string): string {
  const cleaned = raw
    .replace(/^#+\s*/u, "")
    .replace(/[`*_~[\]()]/gu, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48)
    .replace(/-+$/gu, "");
  return cleaned || "note";
}

/**
 * Suggest a clean relative `.md` file path from the first heading or line of content + date.
 */
export function suggestNotePath(
  content: string,
  defaultFolder?: string | null,
  now: Date = new Date(),
): string {
  const datePrefix = now.toISOString().slice(0, 10);
  const lines = content
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line !== "---");

  const headingLine = lines.find((line) => /^#{1,6}\s+\S/u.test(line));
  const candidate = headingLine ?? lines[0] ?? "note";
  const slug = slugifyTitle(candidate);
  const folder = normalizeDefaultFolder(defaultFolder ?? "") || "notes";
  return `${folder}/${datePrefix}-${slug}.md`;
}

function yamlScalar(value: string): string {
  if (/^[A-Za-z0-9._:/-]+$/u.test(value)) {
    return value;
  }
  return JSON.stringify(value);
}

/**
 * Prepend or merge YAML frontmatter with `source_bb_thread: <threadId>`.
 */
export function buildNoteWithThreadFrontmatter(
  content: string,
  threadId: string | null | undefined,
): string {
  const cleanThreadId = threadId?.trim();
  if (!cleanThreadId) return content;

  const frontmatterMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u);
  if (frontmatterMatch) {
    const existingBlock = frontmatterMatch[1] ?? "";
    const rest = content.slice(frontmatterMatch[0].length);
    const filteredLines = existingBlock
      .split(/\r?\n/u)
      .filter((line) => !/^source_bb_thread\s*:/u.test(line));
    filteredLines.push(`source_bb_thread: ${yamlScalar(cleanThreadId)}`);
    return `---\n${filteredLines.join("\n")}\n---\n${rest}`;
  }

  const trimmedStart = content.replace(/^\r?\n+/u, "");
  return `---\nsource_bb_thread: ${yamlScalar(cleanThreadId)}\n---\n\n${trimmedStart}`;
}

/**
 * Remove `source_bb_thread` from YAML frontmatter (and drop the block if it becomes empty).
 */
export function removeThreadFrontmatter(content: string): string {
  const frontmatterMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u);
  if (!frontmatterMatch) return content;
  const existingBlock = frontmatterMatch[1] ?? "";
  const rest = content.slice(frontmatterMatch[0].length);
  const kept = existingBlock
    .split(/\r?\n/u)
    .filter((line) => !/^source_bb_thread\s*:/u.test(line) && line.trim().length > 0);
  if (kept.length === 0) {
    return rest.replace(/^\r?\n+/u, "");
  }
  return `---\n${kept.join("\n")}\n---\n${rest}`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatTimestamp(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const date = typeof value === "number" ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function isConflictError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as Record<string, unknown>;
  if (record.code === "conflict" || record.code === "CONFLICT") return true;
  if (record.status === 409 || record.status === 412) return true;
  const msg =
    typeof record.message === "string"
      ? record.message
      : err instanceof Error
        ? err.message
        : String(err);
  return /\b(409|412|conflict|updated_at changed|if-match|if-none-match)\b/iu.test(msg);
}

export function formatErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (err && typeof err === "object" && typeof (err as Record<string, unknown>).message === "string") {
    return String((err as Record<string, unknown>).message);
  }
  return String(err);
}

export function extractNoteTitle(path: string, content?: string): string {
  if (content) {
    const match = content.match(/^#\s+(.+)$/mu);
    if (match?.[1]?.trim()) return match[1].trim().slice(0, 120);
  }
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.md$/iu, "");
}

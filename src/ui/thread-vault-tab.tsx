import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_copyToClipboard,
  experimental_Icon as BbIcon,
  experimental_useSidebarThreads,
  Markdown,
  UrlLink,
  useBbContext,
  useBbNavigate,
  useRealtime,
  useRpc,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import type {
  LinkedNoteDto,
  TeamRelayRpcContract,
  TrFileDto,
} from "../contracts";
import {
  encodeNavSubPath,
  extractNoteTitle,
  formatBytes,
  formatErrorMessage,
  formatTimestamp,
} from "./vault-utils";

const VAULT_UPDATED_CHANNEL = "vault.updated";
const AUTH_UPDATED_CHANNEL = "auth.updated";

interface PreviewNote {
  shareId: string;
  path: string;
  content: string;
  sha256: string;
  size: number;
  updatedAt: string | null;
}

export function ThreadVaultTab({ threadId }: ExperimentalThreadTabProps) {
  const rpc = useRpc<TeamRelayRpcContract>();
  const navigate = useBbNavigate();
  const bbContext = useBbContext();
  const sidebarThreads = experimental_useSidebarThreads();

  const effectiveProjectId = useMemo(() => {
    if (bbContext.projectId) return bbContext.projectId;
    const match = sidebarThreads.threads.find((t) => t.id === threadId);
    return match?.projectId ?? null;
  }, [bbContext.projectId, sidebarThreads.threads, threadId]);

  const [configured, setConfigured] = useState(true);
  const [boundShareId, setBoundShareId] = useState<string | null>(null);
  const [linkedNotes, setLinkedNotes] = useState<LinkedNoteDto[]>([]);
  const [query, setQuery] = useState("");
  const queryRef = useRef(query);
  queryRef.current = query;
  const [hits, setHits] = useState<TrFileDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [previewNote, setPreviewNote] = useState<PreviewNote | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [attachingKey, setAttachingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const linkedKeys = useMemo(
    () => new Set(linkedNotes.map((n) => `${n.shareId}\0${n.path}`)),
    [linkedNotes],
  );

  const loadTabData = useCallback(async () => {
    setError(null);
    try {
      const [statusRes, notesRes, bindingRes] = await Promise.all([
        rpc.call("status", null),
        rpc.call("getThreadNotes", { threadId }),
        effectiveProjectId
          ? rpc.call("getProjectBinding", { projectId: effectiveProjectId })
          : Promise.resolve({ binding: null }),
      ]);

      setConfigured(statusRes.configured);
      setLinkedNotes(notesRes.notes);

      if (!statusRes.configured) {
        setBoundShareId(null);
        setHits([]);
        return;
      }

      let resolvedShareId = bindingRes.binding?.shareId ?? statusRes.defaultShareId;
      if (!resolvedShareId) {
        const sharesRes = await rpc.call("listShares", { refresh: false });
        resolvedShareId = sharesRes.shares[0]?.shareId ?? null;
      }
      setBoundShareId(resolvedShareId);

      if (resolvedShareId && !queryRef.current.trim()) {
        try {
          const filesRes = await rpc.call("listFiles", {
            shareId: resolvedShareId,
            refresh: false,
          });
          setHits(filesRes.files.slice(0, 20));
        } catch (err) {
          setError(formatErrorMessage(err));
        }
      }
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [effectiveProjectId, rpc, threadId]);

  useEffect(() => {
    void loadTabData();
  }, [loadTabData]);

  useRealtime(VAULT_UPDATED_CHANNEL, () => {
    void loadTabData();
  });

  useRealtime(AUTH_UPDATED_CHANNEL, () => {
    void loadTabData();
  });

  const handleSearch = async (rawQuery: string) => {
    const trimmed = rawQuery.trim();
    if (!trimmed) {
      if (boundShareId) {
        try {
          const filesRes = await rpc.call("listFiles", {
            shareId: boundShareId,
            refresh: false,
          });
          setHits(filesRes.files.slice(0, 20));
        } catch {
          setHits([]);
        }
      } else {
        setHits([]);
      }
      return;
    }

    setSearching(true);
    setError(null);
    try {
      const res = await rpc.call("searchFiles", {
        query: trimmed,
        ...(boundShareId ? { shareId: boundShareId } : {}),
        limit: 20,
      });
      setHits(res.results);
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setSearching(false);
    }
  };

  const handlePreview = async (shareId: string, path: string) => {
    setLoadingPreview(true);
    setError(null);
    setStatusMessage(null);
    try {
      const doc = await rpc.call("readFile", { shareId, path });
      setPreviewNote(doc);
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleAttach = async (shareId: string, path: string, content?: string) => {
    const key = `${shareId}\0${path}`;
    setAttachingKey(key);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await rpc.call("linkNoteToThread", {
        threadId,
        shareId,
        path,
        title: extractNoteTitle(path, content),
      });
      setLinkedNotes(res.notes);
      setStatusMessage(`Attached ${path} to thread.`);
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setAttachingKey(null);
    }
  };

  const handleCopyPreviewUrl = async () => {
    if (!previewNote) return;
    try {
      const res = await rpc.call("getWebShareUrl", {
        shareId: previewNote.shareId,
        path: previewNote.path,
      });
      if (!res.published) {
        setStatusMessage("Web sharing is not enabled for this share.");
        return;
      }
      if (!res.webUrl) {
        setStatusMessage("Web publish domain is not configured on this Control Plane.");
        return;
      }
      const ok = await experimental_copyToClipboard({ text: res.webUrl });
      setStatusMessage(ok ? "Copied Web Share URL." : res.webUrl);
    } catch (err) {
      setError(formatErrorMessage(err));
    }
  };

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-xs text-muted-foreground">
        Loading thread vault…
      </div>
    );
  }

  if (!configured) {
    return (
      <div className="p-4 text-xs text-muted-foreground">
        <p className="font-medium text-foreground">Team Relay is not configured</p>
        <p className="mt-1">
          Set <code className="rounded bg-muted px-1">agentKey</code> in plugin settings to view
          linked notes and search your project vault.
        </p>
        <UrlLink
          href="/settings/plugins/team-relay"
          className="mt-3 inline-flex items-center gap-1 rounded border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
        >
          Open settings
        </UrlLink>
      </div>
    );
  }

  if (previewNote) {
    const isAttached = linkedKeys.has(`${previewNote.shareId}\0${previewNote.path}`);
    return (
      <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
          <button
            type="button"
            onClick={() => setPreviewNote(null)}
            className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-muted"
          >
            <BbIcon name="ArrowLeft" className="size-3" aria-hidden />
            Back
          </button>
          <div className="flex flex-wrap items-center gap-1.5">
            {!isAttached ? (
              <button
                type="button"
                onClick={() =>
                  void handleAttach(previewNote.shareId, previewNote.path, previewNote.content)
                }
                disabled={attachingKey === `${previewNote.shareId}\0${previewNote.path}`}
                className="rounded bg-primary px-2 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                Attach to thread
              </button>
            ) : (
              <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                Attached
              </span>
            )}
            <button
              type="button"
              onClick={() => void handleCopyPreviewUrl()}
              className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
            >
              Copy URL
            </button>
            <button
              type="button"
              onClick={() =>
                navigate.toPluginPanel("team-relay", {
                  subPath: encodeNavSubPath(previewNote.shareId, previewNote.path),
                })
              }
              className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
            >
              Open in Vault
            </button>
          </div>
        </div>

        <div className="border-b border-border bg-muted/30 px-3 py-1.5 text-[11px] text-muted-foreground">
          <div className="truncate font-mono font-medium text-foreground">{previewNote.path}</div>
          <div className="mt-0.5 flex items-center gap-3">
            <span>{formatBytes(previewNote.size)}</span>
            <span>{formatTimestamp(previewNote.updatedAt)}</span>
          </div>
        </div>

        {statusMessage ? (
          <div role="status" className="border-b border-border bg-muted/40 px-3 py-1 text-xs">
            {statusMessage}
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <Markdown content={previewNote.content} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      {error ? (
        <div
          role="alert"
          className="border-b border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      ) : null}
      {statusMessage ? (
        <div role="status" className="border-b border-border bg-muted/40 px-3 py-1.5 text-xs">
          {statusMessage}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {/* Linked notes */}
        <section>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Linked to this thread ({linkedNotes.length})
            </h3>
            <button
              type="button"
              onClick={() => void loadTabData()}
              className="text-[11px] text-muted-foreground hover:text-foreground"
            >
              Refresh
            </button>
          </div>

          {linkedNotes.length === 0 ? (
            <p className="mt-2 rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground">
              No vault notes attached to this thread yet. Search below and click &ldquo;Attach to
              thread&rdquo;, or use &ldquo;Save to Team Relay&rdquo; on any assistant message.
            </p>
          ) : (
            <ul className="mt-2 space-y-1">
              {linkedNotes.map((note) => (
                <li
                  key={`${note.shareId}:${note.path}`}
                  className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-2"
                >
                  <button
                    type="button"
                    onClick={() => void handlePreview(note.shareId, note.path)}
                    disabled={loadingPreview}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="truncate text-xs font-medium text-foreground">
                      {note.title ?? note.path}
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {note.path}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handlePreview(note.shareId, note.path)}
                    className="shrink-0 rounded border border-border px-2 py-0.5 text-[11px] hover:bg-muted"
                  >
                    View
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Quick search in project share */}
        <section className="space-y-2 border-t border-border pt-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Project vault search
            </h3>
            {boundShareId ? (
              <span className="truncate font-mono text-[11px] text-muted-foreground">
                {boundShareId}
              </span>
            ) : null}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSearch(query);
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="search"
              aria-label="Search project vault"
              value={query}
              onChange={(e) => {
                const next = e.target.value;
                setQuery(next);
                if (!next.trim()) {
                  void handleSearch("");
                }
              }}
              placeholder="Search notes in share…"
              className="min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
            />
            <button
              type="submit"
              disabled={searching}
              className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
            >
              {searching ? "…" : "Search"}
            </button>
          </form>

          {loadingPreview ? (
            <p className="text-xs text-muted-foreground">Loading note preview…</p>
          ) : hits.length === 0 ? (
            <p className="py-2 text-xs text-muted-foreground">
              {query.trim() ? "No matching notes." : "No notes in this share yet."}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {hits.map((file) => {
                const key = `${file.shareId}\0${file.path}`;
                const isAttached = linkedKeys.has(key);
                return (
                  <li
                    key={`${file.shareId}:${file.path}`}
                    className="rounded-md border border-border bg-card/60 p-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => void handlePreview(file.shareId, file.path)}
                        className="min-w-0 flex-1 text-left hover:underline"
                      >
                        <div className="truncate font-mono text-xs font-medium text-foreground">
                          {file.path}
                        </div>
                        {file.snippet ? (
                          <div className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
                            {file.snippet}
                          </div>
                        ) : null}
                      </button>
                      {isAttached ? (
                        <span className="shrink-0 rounded bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                          Attached
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleAttach(file.shareId, file.path)}
                          disabled={attachingKey === key}
                          className="shrink-0 rounded border border-border bg-background px-2 py-0.5 text-[11px] font-medium hover:bg-muted disabled:opacity-50"
                        >
                          {attachingKey === key ? "Attaching…" : "Attach to thread"}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import {
  experimental_Icon as BbIcon,
  Markdown,
  useBbContext,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { TeamRelayRpcContract, TrFileDto, TrShareDto } from "../contracts";
import { TR_ICONS } from "./icons";
import {
  closeOverlayModal,
  useTeamRelayOverlayState,
  type TeamRelayOverlayModal,
} from "./overlay-store";
import {
  buildNoteWithThreadFrontmatter,
  encodeNavSubPath,
  extractNoteTitle,
  formatErrorMessage,
  isConflictError,
  removeThreadFrontmatter,
  suggestNotePath,
  validateClientRelativePath,
} from "./vault-utils";

function SaveNoteModal({
  modal,
  onSaved,
}: {
  modal: Extract<TeamRelayOverlayModal, { kind: "save-note" }>;
  onSaved: (message: string) => void;
}) {
  const rpc = useRpc<TeamRelayRpcContract>();
  const bbContext = useBbContext();
  const effectiveProjectId = modal.projectId ?? bbContext.projectId;
  const effectiveThreadId = modal.threadId ?? bbContext.threadId;

  const [shares, setShares] = useState<TrShareDto[]>([]);
  const [shareId, setShareId] = useState("");
  const [path, setPath] = useState(() => suggestNotePath(modal.content));
  const [includeFrontmatter, setIncludeFrontmatter] = useState(Boolean(effectiveThreadId));
  const [bodyContent, setBodyContent] = useState(() =>
    effectiveThreadId
      ? buildNoteWithThreadFrontmatter(modal.content, effectiveThreadId)
      : modal.content,
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [conflictDetected, setConflictDetected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [statusRes, sharesRes, bindingRes] = await Promise.all([
          rpc.call("status", null),
          rpc.call("listShares", { refresh: false }),
          effectiveProjectId
            ? rpc.call("getProjectBinding", { projectId: effectiveProjectId })
            : Promise.resolve({ binding: null }),
        ]);
        if (!active) return;

        setShares(sharesRes.shares);
        const preferredShare =
          bindingRes.binding?.shareId ??
          statusRes.defaultShareId ??
          sharesRes.shares[0]?.shareId ??
          "";
        setShareId(preferredShare);
        if (bindingRes.binding?.defaultFolder) {
          setPath(suggestNotePath(modal.content, bindingRes.binding.defaultFolder));
        }
        if (!statusRes.configured) {
          setError("Team Relay is not configured. Set agentKey in plugin settings first.");
        }
      } catch (err) {
        if (active) setError(formatErrorMessage(err));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [effectiveProjectId, modal.content, rpc]);

  const handleToggleFrontmatter = (checked: boolean) => {
    setIncludeFrontmatter(checked);
    if (checked && effectiveThreadId) {
      setBodyContent(buildNoteWithThreadFrontmatter(bodyContent, effectiveThreadId));
    } else if (!checked) {
      setBodyContent(removeThreadFrontmatter(bodyContent));
    }
  };

  const handleSave = async (allowOverwrite: boolean) => {
    if (!shareId) {
      setError("Select a target Team Relay share.");
      return;
    }
    const validationErr = validateClientRelativePath(path);
    if (validationErr) {
      setError(validationErr);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const cleanPath = path.trim();
      const finalContent =
        includeFrontmatter && effectiveThreadId
          ? buildNoteWithThreadFrontmatter(bodyContent, effectiveThreadId)
          : bodyContent;

      let expectedSha256: string | null | undefined;
      if (allowOverwrite) {
        try {
          const existing = await rpc.call("readFile", { shareId, path: cleanPath });
          expectedSha256 = existing.sha256;
        } catch {
          expectedSha256 = undefined;
        }
      }

      const saved = await rpc.call("upsertFile", {
        shareId,
        path: cleanPath,
        content: finalContent,
        ifNotExists: !allowOverwrite,
        ...(expectedSha256 !== undefined ? { expectedSha256 } : {}),
        ...(effectiveThreadId ? { threadId: effectiveThreadId } : {}),
      });

      closeOverlayModal();
      onSaved(`Saved "${saved.path}" to Team Relay.`);
    } catch (err) {
      if (isConflictError(err)) {
        setConflictDetected(true);
        setError(
          `A note already exists at "${path.trim()}". Choose a different path or overwrite it.`,
        );
      } else {
        setError(formatErrorMessage(err));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Save to Team Relay"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-lg border border-border bg-card p-5 text-foreground shadow-lg">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BbIcon name={TR_ICONS.logo} className="size-4 text-muted-foreground" aria-hidden />
            <h2 className="text-sm font-semibold">Save to Team Relay</h2>
            {modal.isSelection ? (
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                Selection
              </span>
            ) : null}
          </div>
          <button
            type="button"
            onClick={closeOverlayModal}
            aria-label="Close dialog"
            className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            Close
          </button>
        </div>

        {loading ? (
          <div className="py-6 text-center text-xs text-muted-foreground">Loading shares…</div>
        ) : (
          <div className="mt-3 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
            <div>
              <label htmlFor="tr-save-share" className="block text-xs font-medium text-muted-foreground">
                Target share
              </label>
              <select
                id="tr-save-share"
                aria-label="Target share"
                value={shareId}
                onChange={(e) => {
                  setShareId(e.target.value);
                  setConflictDetected(false);
                }}
                className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
              >
                {shares.length === 0 ? (
                  <option value="">No shares available</option>
                ) : (
                  shares.map((s) => (
                    <option key={s.shareId} value={s.shareId}>
                      {s.name}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div>
              <label htmlFor="tr-save-path" className="block text-xs font-medium text-muted-foreground">
                Note path
              </label>
              <input
                id="tr-save-path"
                aria-label="Note path"
                type="text"
                value={path}
                onChange={(e) => {
                  setPath(e.target.value);
                  setConflictDetected(false);
                }}
                className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs"
              />
            </div>

            {effectiveThreadId ? (
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={includeFrontmatter}
                  onChange={(e) => handleToggleFrontmatter(e.target.checked)}
                />
                <span>
                  Include frontmatter{" "}
                  <code className="rounded bg-muted px-1">
                    source_bb_thread: {effectiveThreadId}
                  </code>
                </span>
              </label>
            ) : null}

            <div className="flex min-h-0 flex-1 flex-col">
              <label htmlFor="tr-save-body" className="block text-xs font-medium text-muted-foreground">
                Note content
              </label>
              <textarea
                id="tr-save-body"
                aria-label="Save note content"
                value={bodyContent}
                onChange={(e) => setBodyContent(e.target.value)}
                rows={10}
                className="mt-1 min-h-[160px] flex-1 rounded-md border border-border bg-background p-2.5 font-mono text-xs"
              />
            </div>

            {error ? (
              <div role="alert" className="rounded border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
                {error}
              </div>
            ) : null}
          </div>
        )}

        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={closeOverlayModal}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-xs hover:bg-muted"
          >
            Cancel
          </button>
          {conflictDetected ? (
            <button
              type="button"
              onClick={() => void handleSave(true)}
              disabled={saving}
              className="rounded-md bg-destructive px-3 py-1.5 text-xs font-medium text-destructive-foreground hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "Overwriting…" : "Overwrite existing"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleSave(false)}
              disabled={saving || loading || !shareId}
              className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save to Team Relay"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function SearchVaultModal({
  modal,
  onNotice,
}: {
  modal: Extract<TeamRelayOverlayModal, { kind: "search" }>;
  onNotice: (message: string) => void;
}) {
  const rpc = useRpc<TeamRelayRpcContract>();
  const navigate = useBbNavigate();
  const bbContext = useBbContext();
  const effectiveThreadId = modal.threadId ?? bbContext.threadId;

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<TrFileDto[]>([]);
  const [searching, setSearching] = useState(false);
  const [preview, setPreview] = useState<{ shareId: string; path: string; content: string } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  const runSearch = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setResults([]);
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const res = await rpc.call("searchFiles", { query: trimmed, limit: 25 });
      setResults(res.results);
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setSearching(false);
    }
  };

  const handleOpenPreview = async (shareId: string, path: string) => {
    setError(null);
    try {
      const doc = await rpc.call("readFile", { shareId, path });
      setPreview({ shareId: doc.shareId, path: doc.path, content: doc.content });
    } catch (err) {
      setError(formatErrorMessage(err));
    }
  };

  const handleAttach = async (shareId: string, path: string, content?: string) => {
    if (!effectiveThreadId) return;
    try {
      await rpc.call("linkNoteToThread", {
        threadId: effectiveThreadId,
        shareId,
        path,
        title: extractNoteTitle(path, content),
      });
      onNotice(`Attached "${path}" to thread.`);
      closeOverlayModal();
    } catch (err) {
      setError(formatErrorMessage(err));
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search Team Relay vault"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div className="flex max-h-[80vh] w-full max-w-xl flex-col rounded-lg border border-border bg-card p-5 text-foreground shadow-lg">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Team Relay: Search vault</h2>
          <button
            type="button"
            onClick={closeOverlayModal}
            className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted"
          >
            Close
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch(query);
          }}
          className="mt-3 flex items-center gap-2"
        >
          <input
            type="search"
            aria-label="Vault search query"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search note paths and snippets…"
            autoFocus
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
          />
          <button
            type="submit"
            disabled={searching || !query.trim()}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {searching ? "Searching…" : "Search"}
          </button>
        </form>

        {error ? (
          <div role="alert" className="mt-2 text-xs text-destructive">
            {error}
          </div>
        ) : null}

        <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
          {preview ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
                <span className="truncate font-mono text-xs font-medium">{preview.path}</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPreview(null)}
                    className="rounded border border-border px-2 py-0.5 text-xs hover:bg-muted"
                  >
                    Back
                  </button>
                  {effectiveThreadId ? (
                    <button
                      type="button"
                      onClick={() =>
                        void handleAttach(preview.shareId, preview.path, preview.content)
                      }
                      className="rounded bg-primary px-2 py-0.5 text-xs text-primary-foreground"
                    >
                      Attach to thread
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      navigate.toPluginPanel("team-relay", {
                        subPath: encodeNavSubPath(preview.shareId, preview.path),
                      });
                      closeOverlayModal();
                    }}
                    className="rounded border border-border px-2 py-0.5 text-xs hover:bg-muted"
                  >
                    Open in Vault
                  </button>
                </div>
              </div>
              <Markdown content={preview.content} />
            </div>
          ) : results.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              {query.trim() ? "No matching notes." : "Type a query and press Enter to search."}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {results.map((hit) => (
                <li
                  key={`${hit.shareId}:${hit.path}`}
                  className="flex items-start justify-between gap-2 rounded-md border border-border p-2.5"
                >
                  <button
                    type="button"
                    onClick={() => void handleOpenPreview(hit.shareId, hit.path)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="truncate font-mono text-xs font-medium">{hit.path}</div>
                    {hit.snippet ? (
                      <div className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
                        {hit.snippet}
                      </div>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      navigate.toPluginPanel("team-relay", {
                        subPath: encodeNavSubPath(hit.shareId, hit.path),
                      });
                      closeOverlayModal();
                    }}
                    className="shrink-0 rounded border border-border px-2 py-0.5 text-[11px] hover:bg-muted"
                  >
                    Open
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

export function TeamRelayOverlay() {
  const rpc = useRpc<TeamRelayRpcContract>();
  const { modal, syncRequestSeq } = useTeamRelayOverlayState();
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const lastHandledSyncRef = useRef(syncRequestSeq);

  useEffect(() => {
    if (syncRequestSeq === lastHandledSyncRef.current) return;
    lastHandledSyncRef.current = syncRequestSeq;

    void (async () => {
      setNotice({ kind: "info", text: "Syncing Team Relay index…" });
      try {
        const res = await rpc.call("syncNow", {});
        const firstErr = Object.values(res.errors)[0];
        if (firstErr) {
          setNotice({ kind: "error", text: `Team Relay sync failed: ${firstErr}` });
        } else {
          setNotice({
            kind: "info",
            text: `Team Relay synced ${res.sharesCount} share(s), ${res.filesCount} file(s).`,
          });
        }
      } catch (err) {
        setNotice({
          kind: "error",
          text: `Team Relay sync failed: ${formatErrorMessage(err)}`,
        });
      }
    })();
  }, [rpc, syncRequestSeq]);

  useEffect(() => {
    if (!modal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeOverlayModal();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modal]);

  return (
    <>
      {modal?.kind === "save-note" ? (
        <SaveNoteModal
          modal={modal}
          onSaved={(text) => setNotice({ kind: "info", text })}
        />
      ) : null}
      {modal?.kind === "search" ? (
        <SearchVaultModal
          modal={modal}
          onNotice={(text) => setNotice({ kind: "info", text })}
        />
      ) : null}
      {notice ? (
        <div
          role={notice.kind === "error" ? "alert" : "status"}
          className={
            notice.kind === "error"
              ? "fixed bottom-4 right-4 z-50 flex items-center gap-3 rounded-md border border-destructive/40 bg-card px-3.5 py-2 text-xs text-destructive shadow-md"
              : "fixed bottom-4 right-4 z-50 flex items-center gap-3 rounded-md border border-border bg-card px-3.5 py-2 text-xs text-foreground shadow-md"
          }
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-muted-foreground hover:text-foreground"
          >
            Dismiss
          </button>
        </div>
      ) : null}
    </>
  );
}

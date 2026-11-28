import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import type {
  TeamRelayRpcContract,
  TrFileDto,
  TrProjectBindingDto,
  TrShareDto,
} from "../contracts";
import { TR_ICONS } from "./icons";
import {
  buildVaultTree,
  decodeNavSubPath,
  encodeNavSubPath,
  formatBytes,
  formatErrorMessage,
  formatTimestamp,
  isConflictError,
  normalizeDefaultFolder,
  validateClientRelativePath,
  type VaultTreeNode,
} from "./vault-utils";

const VAULT_UPDATED_CHANNEL = "vault.updated";
const AUTH_UPDATED_CHANNEL = "auth.updated";

const CP_URL_PRESETS = [
  { label: "Global (cp.tr.entire.vc)", url: "https://cp.tr.entire.vc" },
  { label: "RU (cp.teamrelay.ru)", url: "https://cp.teamrelay.ru" },
] as const;

interface StatusSnapshot {
  configured: boolean;
  connected: boolean;
  cpUrl: string;
  accountEmail: string | null;
  defaultShareId: string | null;
  writeApprovalMode: string;
  sharesCount: number;
  filesCount: number;
  lastSyncAt: number | null;
  lastError: string | null;
}

interface DeviceConnectSessionUi {
  sessionId: string;
  cpUrl: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresAt: number;
  intervalSeconds: number;
}

function formatConnectedIdentity(status: StatusSnapshot | null): string {
  if (!status) return "";
  if (status.accountEmail) return status.accountEmail;
  try {
    return new URL(status.cpUrl).host || status.cpUrl;
  } catch {
    return status.cpUrl;
  }
}

interface LoadedNote {
  shareId: string;
  path: string;
  content: string;
  sha256: string;
  size: number;
  updatedAt: string | null;
  mime: string;
}

interface ConflictState {
  message: string;
  remoteSha256: string | null;
  remoteUpdatedAt: string | null;
  remoteContent: string | null;
}

function VaultTreeItems({
  nodes,
  depth,
  expandedFolders,
  selectedPath,
  onToggleFolder,
  onSelectFile,
}: {
  nodes: readonly VaultTreeNode[];
  depth: number;
  expandedFolders: ReadonlySet<string>;
  selectedPath: string | null;
  onToggleFolder: (folderPath: string) => void;
  onSelectFile: (path: string) => void;
}) {
  return (
    <div role={depth === 0 ? "tree" : "group"} aria-label={depth === 0 ? "Vault files" : undefined}>
      {nodes.map((node) => {
        if (node.kind === "folder") {
          const isExpanded = expandedFolders.has(node.path);
          return (
            <div key={`folder:${node.path}`} role="treeitem" aria-expanded={isExpanded}>
              <button
                type="button"
                onClick={() => onToggleFolder(node.path)}
                style={{ paddingLeft: `${8 + depth * 14}px` }}
                className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground"
              >
                <BbIcon
                  name={isExpanded ? "ChevronDown" : "ChevronRight"}
                  className="size-3.5 shrink-0"
                  aria-hidden
                />
                <BbIcon name="Folder" className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate font-medium">{node.name}</span>
              </button>
              {isExpanded ? (
                <VaultTreeItems
                  nodes={node.children}
                  depth={depth + 1}
                  expandedFolders={expandedFolders}
                  selectedPath={selectedPath}
                  onToggleFolder={onToggleFolder}
                  onSelectFile={onSelectFile}
                />
              ) : null}
            </div>
          );
        }

        const isSelected = selectedPath === node.path;
        return (
          <div key={`file:${node.path}`} role="treeitem" aria-selected={isSelected}>
            <button
              type="button"
              onClick={() => onSelectFile(node.path)}
              aria-current={isSelected ? "page" : undefined}
              style={{ paddingLeft: `${12 + depth * 14}px` }}
              className={
                isSelected
                  ? "flex w-full items-center gap-1.5 rounded bg-accent px-2 py-1 text-left text-xs font-medium text-accent-foreground"
                  : "flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-xs text-foreground hover:bg-muted/60"
              }
            >
              <BbIcon name="FileText" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate">{node.name}</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function TeamRelayNavPanel({ subPath }: PluginNavPanelProps) {
  const rpc = useRpc<TeamRelayRpcContract>();
  const navigate = useBbNavigate();
  const bbContext = useBbContext();
  const sidebarThreads = experimental_useSidebarThreads();

  const decodedSubPath = useMemo(() => decodeNavSubPath(subPath), [subPath]);

  const [status, setStatus] = useState<StatusSnapshot | null>(null);
  const [shares, setShares] = useState<TrShareDto[]>([]);
  const [sharesFromCache, setSharesFromCache] = useState(false);
  const [files, setFiles] = useState<TrFileDto[]>([]);
  const [filesFromCache, setFilesFromCache] = useState(false);
  const [selectedShareId, setSelectedShareId] = useState<string>("");

  const [targetProjectId, setTargetProjectId] = useState<string>("");
  const [binding, setBinding] = useState<TrProjectBindingDto | null>(null);
  const [defaultFolderInput, setDefaultFolderInput] = useState<string>("");
  const [bindingSaving, setBindingSaving] = useState(false);

  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchResults, setSearchResults] = useState<TrFileDto[] | null>(null);
  const [searching, setSearching] = useState(false);

  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());

  const [loadedNote, setLoadedNote] = useState<LoadedNote | null>(null);
  const [draftContent, setDraftContent] = useState<string>("");
  const [editorMode, setEditorMode] = useState<"preview" | "edit">("preview");
  const [loadingNote, setLoadingNote] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [deletingNote, setDeletingNote] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const [creatingNote, setCreatingNote] = useState(false);
  const [newNotePath, setNewNotePath] = useState("");
  const [newNoteContent, setNewNoteContent] = useState("# New Note\n\n");
  const [newNoteError, setNewNoteError] = useState<string | null>(null);

  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<"tree" | "note">(() =>
    decodedSubPath.path ? "note" : "tree",
  );

  // Connect / Disconnect state (never holds agentKey after submit)
  const [connectCpUrl, setConnectCpUrl] = useState<string>(CP_URL_PRESETS[0].url);
  const cpUrlTouchedRef = useRef(false);
  const [deviceSession, setDeviceSession] = useState<DeviceConnectSessionUi | null>(null);
  const [deviceStarting, setDeviceStarting] = useState(false);
  const [deviceStatusText, setDeviceStatusText] = useState<string | null>(null);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualAgentKey, setManualAgentKey] = useState("");
  const [manualDefaultShareId, setManualDefaultShareId] = useState("");
  const [manualConnecting, setManualConnecting] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadedNoteRef = useRef<LoadedNote | null>(null);
  loadedNoteRef.current = loadedNote;
  const draftContentRef = useRef<string>(draftContent);
  draftContentRef.current = draftContent;

  const availableProjects = sidebarThreads.projects;
  const effectiveProjectId = useMemo(() => {
    if (bbContext.projectId) return bbContext.projectId;
    if (targetProjectId) return targetProjectId;
    return availableProjects[0]?.id ?? "";
  }, [bbContext.projectId, targetProjectId, availableProjects]);

  const activeProjectName = useMemo(() => {
    if (!effectiveProjectId) return null;
    return (
      availableProjects.find((p) => p.id === effectiveProjectId)?.name ?? effectiveProjectId
    );
  }, [availableProjects, effectiveProjectId]);

  const isDirty = loadedNote !== null && draftContent !== loadedNote.content;

  const vaultTree = useMemo(() => buildVaultTree(files), [files]);

  const loadFilesForShare = useCallback(
    async (shareId: string, refresh = false) => {
      if (!shareId) {
        setFiles([]);
        return;
      }
      try {
        const res = await rpc.call("listFiles", { shareId, refresh });
        setFiles(res.files);
        setFilesFromCache(res.fromCache);
        setExpandedFolders((prev) => {
          if (prev.size > 0) return prev;
          const next = new Set<string>();
          for (const file of res.files) {
            const firstSlash = file.path.indexOf("/");
            if (firstSlash > 0) {
              next.add(file.path.slice(0, firstSlash));
            }
          }
          return next;
        });
      } catch (err) {
        setErrorBanner(formatErrorMessage(err));
      }
    },
    [rpc],
  );

  const openNote = useCallback(
    async (shareId: string, path: string, options?: { updateUrl?: boolean }) => {
      if (!shareId || !path) return;
      setMobilePane("note");
      setLoadingNote(true);
      setCreatingNote(false);
      setConfirmDeleteOpen(false);
      setConflict(null);
      setErrorBanner(null);
      try {
        const doc = await rpc.call("readFile", { shareId, path });
        setLoadedNote(doc);
        setDraftContent(doc.content);
        setEditorMode("preview");
        if (options?.updateUrl !== false) {
          navigate.toPluginPanel("team-relay", {
            subPath: encodeNavSubPath(shareId, path),
          });
        }
      } catch (err) {
        if (!loadedNoteRef.current) {
          setMobilePane("tree");
        }
        setErrorBanner(formatErrorMessage(err));
      } finally {
        setLoadingNote(false);
      }
    },
    [navigate, rpc],
  );

  const loadWorkspace = useCallback(
    async (options?: { refresh?: boolean }) => {
      setErrorBanner(null);
      try {
        const nextStatus = await rpc.call("status", null);
        setStatus(nextStatus);
        if (!cpUrlTouchedRef.current && nextStatus.cpUrl) {
          setConnectCpUrl(nextStatus.cpUrl);
        }
        if (!nextStatus.configured) {
          setShares([]);
          setFiles([]);
          setSelectedShareId("");
          setLoadedNote(null);
          setDraftContent("");
          setSearchResults(null);
          setCreatingNote(false);
          setConflict(null);
          setLoadingInitial(false);
          return;
        }

        const [sharesRes, bindingRes] = await Promise.all([
          rpc.call("listShares", { refresh: options?.refresh ?? false }),
          effectiveProjectId
            ? rpc.call("getProjectBinding", { projectId: effectiveProjectId })
            : Promise.resolve({ binding: null }),
        ]);

        if (sharesRes.shares.length === 0 && Object.keys(sharesRes.errors).length > 0) {
          const recheckedStatus = await rpc.call("status", null);
          setStatus(recheckedStatus);
          if (!recheckedStatus.configured) {
            setShares([]);
            setFiles([]);
            setSelectedShareId("");
            setLoadedNote(null);
            setDraftContent("");
            setSearchResults(null);
            setCreatingNote(false);
            setConflict(null);
            setLoadingInitial(false);
            return;
          }
        }

        setShares(sharesRes.shares);
        setSharesFromCache(sharesRes.fromCache);
        const shareErr = Object.values(sharesRes.errors)[0];
        if (shareErr) {
          setErrorBanner(shareErr);
        } else if (nextStatus.lastError) {
          setErrorBanner(nextStatus.lastError);
        }

        const currentBinding = bindingRes.binding;
        setBinding(currentBinding);
        setDefaultFolderInput(currentBinding?.defaultFolder ?? "");

        const preferredShareId =
          decodedSubPath.shareId ??
          (selectedShareId && sharesRes.shares.some((s) => s.shareId === selectedShareId)
            ? selectedShareId
            : null) ??
          currentBinding?.shareId ??
          nextStatus.defaultShareId ??
          sharesRes.shares[0]?.shareId ??
          "";

        setSelectedShareId(preferredShareId);
        if (preferredShareId) {
          await loadFilesForShare(preferredShareId, options?.refresh ?? false);
          const alreadyLoaded =
            loadedNoteRef.current !== null &&
            loadedNoteRef.current.shareId === preferredShareId &&
            loadedNoteRef.current.path === decodedSubPath.path;
          if (decodedSubPath.path && !alreadyLoaded) {
            await openNote(preferredShareId, decodedSubPath.path, { updateUrl: false });
          }
        } else {
          setFiles([]);
        }
      } catch (err) {
        setErrorBanner(formatErrorMessage(err));
      } finally {
        setLoadingInitial(false);
      }
    },
    [
      decodedSubPath.path,
      decodedSubPath.shareId,
      effectiveProjectId,
      loadFilesForShare,
      openNote,
      rpc,
      selectedShareId,
    ],
  );

  useEffect(() => {
    void loadWorkspace();
    // Initial load and when project or subPath changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveProjectId, decodedSubPath.shareId, decodedSubPath.path]);

  useRealtime(AUTH_UPDATED_CHANNEL, () => {
    setDeviceSession(null);
    setDeviceStatusText(null);
    setDeviceError(null);
    void loadWorkspace({ refresh: false });
  });

  useEffect(() => {
    if (!deviceSession) return;
    let active = true;

    const schedulePoll = (delaySeconds: number) => {
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
      }
      pollTimerRef.current = setTimeout(() => {
        void runPoll();
      }, Math.max(1, delaySeconds) * 1000);
    };

    const runPoll = async () => {
      if (!active) return;
      if (Date.now() >= deviceSession.expiresAt) {
        setDeviceSession(null);
        setDeviceStatusText(null);
        setDeviceError("Authorization timed out. Click Connect with browser to try again.");
        return;
      }
      try {
        const res = await rpc.call("pollDeviceConnect", { sessionId: deviceSession.sessionId });
        if (!active) return;

        if (res.status === "approved") {
          setDeviceSession(null);
          setDeviceStatusText(null);
          setDeviceError(null);
          setFeedbackBanner(
            res.userEmail
              ? `Connected to Team Relay as ${res.userEmail}.`
              : "Connected to Team Relay.",
          );
          await loadWorkspace({ refresh: true });
          return;
        }

        if (res.status === "denied") {
          setDeviceSession(null);
          setDeviceStatusText(null);
          setDeviceError(res.message ?? "Authorization was denied in browser.");
          return;
        }

        if (res.status === "expired") {
          setDeviceSession(null);
          setDeviceStatusText(null);
          setDeviceError(res.message ?? "Authorization code expired. Please try again.");
          return;
        }

        const nextInterval = res.interval ?? deviceSession.intervalSeconds;
        setDeviceStatusText(
          res.status === "slow_down"
            ? "Waiting for approval in browser (slowing down polling)…"
            : "Waiting for approval in browser…",
        );
        schedulePoll(nextInterval);
      } catch (err) {
        if (!active) return;
        setDeviceError(formatErrorMessage(err));
        schedulePoll(deviceSession.intervalSeconds);
      }
    };

    schedulePoll(deviceSession.intervalSeconds);

    return () => {
      active = false;
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [deviceSession, loadWorkspace, rpc]);

  const handleStartDeviceConnect = async () => {
    setDeviceStarting(true);
    setDeviceError(null);
    setManualError(null);
    setDeviceStatusText(null);
    try {
      const started = await rpc.call("startDeviceConnect", {
        cpUrl: connectCpUrl.trim() || undefined,
      });
      setDeviceSession({
        sessionId: started.sessionId,
        cpUrl: started.cpUrl,
        userCode: started.userCode,
        verificationUri: started.verificationUri,
        verificationUriComplete: started.verificationUriComplete,
        expiresAt: Date.now() + started.expiresIn * 1000,
        intervalSeconds: started.interval,
      });
      setDeviceStatusText("Waiting for approval in browser…");
    } catch (err) {
      setDeviceError(formatErrorMessage(err));
    } finally {
      setDeviceStarting(false);
    }
  };

  const handleCancelDeviceConnect = async () => {
    const currentId = deviceSession?.sessionId;
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setDeviceSession(null);
    setDeviceStatusText(null);
    setDeviceError(null);
    try {
      await rpc.call("cancelDeviceConnect", currentId ? { sessionId: currentId } : {});
    } catch {
      // Ignore cancel cleanup errors.
    }
  };

  const handleManualConnectSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const key = manualAgentKey.trim();
    if (!key) {
      setManualError("Enter a Team Relay Agent Key (tr_agent_...).");
      return;
    }
    setManualConnecting(true);
    setManualError(null);
    setDeviceError(null);
    try {
      await rpc.call("connectWithKey", {
        cpUrl: connectCpUrl.trim() || undefined,
        agentKey: key,
        ...(manualDefaultShareId.trim()
          ? { defaultShareId: manualDefaultShareId.trim() }
          : {}),
      });
      setManualAgentKey("");
      setManualDefaultShareId("");
      setManualOpen(false);
      setFeedbackBanner("Connected to Team Relay with Agent Key.");
      await loadWorkspace({ refresh: true });
    } catch (err) {
      setManualError(formatErrorMessage(err));
    } finally {
      setManualConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setErrorBanner(null);
    setFeedbackBanner(null);
    try {
      await rpc.call("disconnect", null);
      setLoadedNote(null);
      setDraftContent("");
      setShares([]);
      setFiles([]);
      setSelectedShareId("");
      setSearchQuery("");
      setSearchResults(null);
      setCreatingNote(false);
      setConflict(null);
      setConfirmDeleteOpen(false);
      setDeviceSession(null);
      setDeviceStatusText(null);
      setDeviceError(null);
      await loadWorkspace({ refresh: false });
    } catch (err) {
      setErrorBanner(formatErrorMessage(err));
    } finally {
      setDisconnecting(false);
    }
  };

  useRealtime(VAULT_UPDATED_CHANNEL, () => {
    void (async () => {
      try {
        const nextStatus = await rpc.call("status", null);
        setStatus(nextStatus);
        if (!nextStatus.configured) return;
        const sharesRes = await rpc.call("listShares", { refresh: false });
        setShares(sharesRes.shares);
        setSharesFromCache(sharesRes.fromCache);
        if (selectedShareId) {
          const filesRes = await rpc.call("listFiles", {
            shareId: selectedShareId,
            refresh: false,
          });
          setFiles(filesRes.files);
          setFilesFromCache(filesRes.fromCache);

          const activeNote = loadedNoteRef.current;
          if (activeNote && activeNote.shareId === selectedShareId) {
            const remoteEntry = filesRes.files.find((f) => f.path === activeNote.path);
            const hasRemoteChange =
              remoteEntry !== undefined &&
              ((remoteEntry.sha256 !== null && remoteEntry.sha256 !== activeNote.sha256) ||
                (remoteEntry.updatedAt !== null &&
                  activeNote.updatedAt !== null &&
                  remoteEntry.updatedAt !== activeNote.updatedAt));
            if (hasRemoteChange) {
              const dirtyNow = draftContentRef.current !== activeNote.content;
              if (dirtyNow) {
                setConflict({
                  message:
                    "This note was updated remotely while you have unsaved edits. Reload or force overwrite.",
                  remoteSha256: remoteEntry.sha256,
                  remoteUpdatedAt: remoteEntry.updatedAt,
                  remoteContent: null,
                });
              }
            }
          }
        }
      } catch {
        // Ignore transient refresh errors on background realtime push.
      }
    })();
  });

  const handleShareChange = async (nextShareId: string) => {
    setSelectedShareId(nextShareId);
    setExpandedFolders(new Set());
    setLoadedNote(null);
    setDraftContent("");
    setConflict(null);
    setConfirmDeleteOpen(false);
    setSearchQuery("");
    setSearchResults(null);
    setCreatingNote(false);
    setMobilePane("tree");
    setErrorBanner(null);
    if (nextShareId) {
      await loadFilesForShare(nextShareId, false);
    } else {
      setFiles([]);
    }
  };

  const handleBindProject = async () => {
    if (!effectiveProjectId || !selectedShareId) return;
    setBindingSaving(true);
    setErrorBanner(null);
    setFeedbackBanner(null);
    try {
      const shareObj = shares.find((s) => s.shareId === selectedShareId);
      const res = await rpc.call("setProjectBinding", {
        projectId: effectiveProjectId,
        shareId: selectedShareId,
        shareName: shareObj?.name ?? null,
        defaultFolder: normalizeDefaultFolder(defaultFolderInput),
      });
      setBinding(res.binding);
      setDefaultFolderInput(res.binding.defaultFolder);
      setFeedbackBanner(
        `Bound project "${activeProjectName ?? effectiveProjectId}" to ${shareObj?.name ?? selectedShareId}.`,
      );
    } catch (err) {
      setErrorBanner(formatErrorMessage(err));
    } finally {
      setBindingSaving(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    setErrorBanner(null);
    setFeedbackBanner(null);
    try {
      const res = await rpc.call("syncNow", {});
      const firstErr = Object.values(res.errors)[0];
      if (firstErr) {
        setErrorBanner(firstErr);
      } else {
        setFeedbackBanner(
          `Synced ${res.sharesCount} share(s), ${res.filesCount} file(s).`,
        );
      }
      await loadWorkspace({ refresh: false });
    } catch (err) {
      setErrorBanner(formatErrorMessage(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleSearchSubmit = async (rawQuery: string) => {
    const trimmed = rawQuery.trim();
    if (!trimmed) {
      setSearchResults(null);
      return;
    }
    setSearching(true);
    setErrorBanner(null);
    try {
      const res = await rpc.call("searchFiles", {
        query: trimmed,
        ...(selectedShareId ? { shareId: selectedShareId } : {}),
        limit: 50,
      });
      setSearchResults(res.results);
    } catch (err) {
      setErrorBanner(formatErrorMessage(err));
    } finally {
      setSearching(false);
    }
  };

  const handleSaveNote = async (forceOverwrite = false) => {
    if (!loadedNote) return;
    setSavingNote(true);
    setErrorBanner(null);
    setFeedbackBanner(null);

    try {
      const expectedSha256 = forceOverwrite
        ? (conflict?.remoteSha256 ?? loadedNote.sha256)
        : loadedNote.sha256;
      const saved = await rpc.call("upsertFile", {
        shareId: loadedNote.shareId,
        path: loadedNote.path,
        content: draftContent,
        expectedSha256,
        ...(!forceOverwrite && loadedNote.updatedAt
          ? { expectedUpdatedAt: loadedNote.updatedAt }
          : {}),
      });
      setLoadedNote({
        ...loadedNote,
        content: draftContent,
        sha256: saved.sha256,
        size: saved.size,
        updatedAt: saved.updatedAt,
      });
      setConflict(null);
      setFeedbackBanner(`Saved ${saved.path} (${formatBytes(saved.size)}).`);
      await loadFilesForShare(loadedNote.shareId, false);
    } catch (err) {
      if (isConflictError(err)) {
        let remoteSha256: string | null = null;
        let remoteUpdatedAt: string | null = null;
        let remoteContent: string | null = null;
        try {
          const latest = await rpc.call("readFile", {
            shareId: loadedNote.shareId,
            path: loadedNote.path,
          });
          remoteSha256 = latest.sha256;
          remoteUpdatedAt = latest.updatedAt;
          remoteContent = latest.content;
        } catch {
          // Keep conflict banner even if remote re-read fails.
        }
        setConflict({
          message: formatErrorMessage(err),
          remoteSha256,
          remoteUpdatedAt,
          remoteContent,
        });
      } else {
        setErrorBanner(formatErrorMessage(err));
      }
    } finally {
      setSavingNote(false);
    }
  };

  const handleReloadRemote = async () => {
    if (!loadedNote) return;
    if (conflict?.remoteContent !== null && conflict?.remoteContent !== undefined && conflict.remoteSha256) {
      setLoadedNote({
        ...loadedNote,
        content: conflict.remoteContent,
        sha256: conflict.remoteSha256,
        updatedAt: conflict.remoteUpdatedAt,
        size: new TextEncoder().encode(conflict.remoteContent).byteLength,
      });
      setDraftContent(conflict.remoteContent);
      setConflict(null);
      setFeedbackBanner(`Reloaded latest version of ${loadedNote.path}.`);
      return;
    }
    await openNote(loadedNote.shareId, loadedNote.path, { updateUrl: false });
  };

  const handleCreateNoteSubmit = async () => {
    if (!selectedShareId) {
      setNewNoteError("Select a share before creating a note.");
      return;
    }
    const validationError = validateClientRelativePath(newNotePath);
    if (validationError) {
      setNewNoteError(validationError);
      return;
    }
    setSavingNote(true);
    setNewNoteError(null);
    setErrorBanner(null);
    try {
      const cleanPath = newNotePath.trim();
      const created = await rpc.call("upsertFile", {
        shareId: selectedShareId,
        path: cleanPath,
        content: newNoteContent,
        ifNotExists: true,
      });
      setCreatingNote(false);
      setLoadedNote({
        shareId: created.shareId,
        path: created.path,
        content: newNoteContent,
        sha256: created.sha256,
        size: created.size,
        updatedAt: created.updatedAt,
        mime: "text/markdown",
      });
      setDraftContent(newNoteContent);
      setEditorMode("edit");
      setFeedbackBanner(`Created ${created.path}.`);
      await loadFilesForShare(selectedShareId, false);
      navigate.toPluginPanel("team-relay", {
        subPath: encodeNavSubPath(created.shareId, created.path),
      });
    } catch (err) {
      setNewNoteError(formatErrorMessage(err));
    } finally {
      setSavingNote(false);
    }
  };

  const handleDeleteNote = async () => {
    if (!loadedNote) return;
    setDeletingNote(true);
    setErrorBanner(null);
    try {
      await rpc.call("deleteFile", {
        shareId: loadedNote.shareId,
        path: loadedNote.path,
        expectedSha256: loadedNote.sha256,
      });
      const deletedPath = loadedNote.path;
      const shareId = loadedNote.shareId;
      setLoadedNote(null);
      setDraftContent("");
      setConfirmDeleteOpen(false);
      setConflict(null);
      setMobilePane("tree");
      setFeedbackBanner(`Deleted ${deletedPath}.`);
      await loadFilesForShare(shareId, false);
    } catch (err) {
      setErrorBanner(formatErrorMessage(err));
    } finally {
      setDeletingNote(false);
    }
  };

  const handleCopyWebUrl = async () => {
    if (!loadedNote) return;
    setErrorBanner(null);
    setFeedbackBanner(null);
    try {
      const res = await rpc.call("getWebShareUrl", {
        shareId: loadedNote.shareId,
        path: loadedNote.path,
      });
      if (!res.published) {
        setFeedbackBanner("Web sharing is not published for this share.");
        return;
      }
      if (!res.webUrl) {
        setFeedbackBanner("Web publish domain is not configured on this Control Plane.");
        return;
      }
      const copied = await experimental_copyToClipboard({ text: res.webUrl });
      setFeedbackBanner(
        copied ? `Copied Web Share URL: ${res.webUrl}` : `Web Share URL: ${res.webUrl}`,
      );
    } catch (err) {
      setErrorBanner(formatErrorMessage(err));
    }
  };

  const handleOpenInThread = () => {
    if (!loadedNote) return;
    const prompt = `Work on Team Relay note \`${loadedNote.path}\` in share \`${loadedNote.shareId}\`. Read it first with \`tr_read_file\`.`;
    navigate.toCompose({
      projectId: effectiveProjectId || undefined,
      initialPrompt: prompt,
      focusPrompt: true,
    });
  };

  const handleStartNewNote = () => {
    const folder = binding?.shareId === selectedShareId ? binding.defaultFolder : "";
    const prefix = folder ? `${folder}/` : "notes/";
    setNewNotePath(`${prefix}untitled.md`);
    setNewNoteContent("# Untitled Note\n\n");
    setNewNoteError(null);
    setCreatingNote(true);
    setMobilePane("note");
    setConfirmDeleteOpen(false);
  };

  if (loadingInitial) {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
        Loading Team Relay vault…
      </div>
    );
  }

  if (status && !status.configured) {
    return (
      <div className="h-full min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-xl rounded-lg border border-border bg-card p-5 sm:p-6">
          <div className="flex items-center gap-2">
            <BbIcon name={TR_ICONS.logo} className="size-5 text-muted-foreground" aria-hidden />
            <h1 className="text-base font-semibold text-foreground">Connect Team Relay</h1>
          </div>
          <p className="mt-2 text-sm text-muted-foreground">
            Sign in with your browser to authorize BB for your Team Relay shares. Credentials are
            stored locally as secrets and never exposed to the browser.
          </p>

          {/* Control Plane URL presets + custom input */}
          <div className="mt-4 space-y-2">
            <label
              htmlFor="tr-connect-cp-url"
              className="block text-xs font-medium text-muted-foreground"
            >
              Control Plane URL
            </label>
            <div className="flex flex-wrap gap-1.5">
              {CP_URL_PRESETS.map((preset) => {
                const isSelected = connectCpUrl.trim().replace(/\/+$/u, "") === preset.url;
                return (
                  <button
                    key={preset.url}
                    type="button"
                    disabled={deviceSession !== null || deviceStarting}
                    onClick={() => {
                      setConnectCpUrl(preset.url);
                      cpUrlTouchedRef.current = true;
                    }}
                    className={
                      isSelected
                        ? "rounded-md border border-primary bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary"
                        : "rounded-md border border-border bg-background px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                    }
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <input
              id="tr-connect-cp-url"
              aria-label="Control Plane URL"
              type="url"
              value={connectCpUrl}
              disabled={deviceSession !== null || deviceStarting}
              onChange={(e) => {
                setConnectCpUrl(e.target.value);
                cpUrlTouchedRef.current = true;
              }}
              placeholder="https://cp.tr.entire.vc"
              className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground disabled:opacity-60"
            />
          </div>

          {/* Active Device Flow card or primary Connect button */}
          {deviceSession ? (
            <div className="mt-4 rounded-md border border-border bg-muted/40 p-4">
              <div className="text-xs font-medium text-muted-foreground">
                Confirm this code in Team Relay
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code
                  data-testid="tr-device-user-code"
                  className="rounded-md border border-border bg-background px-3 py-1.5 font-mono text-lg font-semibold tracking-widest text-foreground"
                >
                  {deviceSession.userCode}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void experimental_copyToClipboard({ text: deviceSession.userCode });
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground hover:bg-muted"
                >
                  <BbIcon name="Copy" className="size-3" aria-hidden />
                  Copy code
                </button>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <a
                  href={deviceSession.verificationUriComplete}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
                >
                  <BbIcon name="ExternalLink" className="size-3.5" aria-hidden />
                  Open Team Relay to approve
                </a>
                <button
                  type="button"
                  onClick={() => void handleCancelDeviceConnect()}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
                >
                  Cancel
                </button>
              </div>
              {deviceStatusText ? (
                <p role="status" className="mt-2.5 text-xs text-muted-foreground">
                  {deviceStatusText}
                </p>
              ) : null}
            </div>
          ) : (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={deviceStarting || !connectCpUrl.trim()}
                onClick={() => void handleStartDeviceConnect()}
                className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3.5 py-2 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                <BbIcon name="ExternalLink" className="size-3.5" aria-hidden />
                {deviceStarting ? "Starting…" : "Connect with browser"}
              </button>
              <UrlLink
                href="/settings/plugins/team-relay"
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-2 text-xs font-medium text-foreground hover:bg-muted"
              >
                <BbIcon name="Settings" className="size-3.5" aria-hidden />
                Plugin settings
              </UrlLink>
            </div>
          )}

          {deviceError || status.lastError ? (
            <div
              role="alert"
              className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {deviceError ?? status.lastError}
            </div>
          ) : null}

          {/* Collapsible manual Agent Key fallback */}
          <div className="mt-5 border-t border-border pt-4">
            <button
              type="button"
              aria-expanded={manualOpen}
              onClick={() => setManualOpen((prev) => !prev)}
              className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <BbIcon
                name={manualOpen ? "ChevronDown" : "ChevronRight"}
                className="size-3.5"
                aria-hidden
              />
              Or connect with Agent Key manually
            </button>
            {manualOpen ? (
              <form onSubmit={(e) => void handleManualConnectSubmit(e)} className="mt-3 space-y-2.5">
                <div>
                  <label
                    htmlFor="tr-manual-agent-key"
                    className="block text-xs font-medium text-muted-foreground"
                  >
                    Agent Key
                  </label>
                  <input
                    id="tr-manual-agent-key"
                    aria-label="Agent Key"
                    type="password"
                    autoComplete="off"
                    value={manualAgentKey}
                    onChange={(e) => setManualAgentKey(e.target.value)}
                    placeholder="tr_agent_..."
                    className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground"
                  />
                </div>
                <div>
                  <label
                    htmlFor="tr-manual-default-share"
                    className="block text-xs font-medium text-muted-foreground"
                  >
                    Default Share ID (optional)
                  </label>
                  <input
                    id="tr-manual-default-share"
                    aria-label="Default Share ID"
                    type="text"
                    value={manualDefaultShareId}
                    onChange={(e) => setManualDefaultShareId(e.target.value)}
                    placeholder="Share UUID or web slug"
                    className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground"
                  />
                </div>
                {manualError ? (
                  <div
                    role="alert"
                    className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    {manualError}
                  </div>
                ) : null}
                <button
                  type="submit"
                  disabled={manualConnecting || !manualAgentKey.trim()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
                >
                  {manualConnecting ? "Connecting…" : "Connect with Agent Key"}
                </button>
              </form>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  const isSelectedShareBound =
    Boolean(selectedShareId) && binding !== null && binding.shareId === selectedShareId;

  return (
    <div
      data-mobile-pane={mobilePane}
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      {errorBanner ? (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive sm:px-4"
        >
          <span className="min-w-0 flex-1 break-words">{errorBanner}</span>
          <button
            type="button"
            onClick={() => void loadWorkspace({ refresh: true })}
            className="shrink-0 rounded border border-destructive/40 px-2 py-0.5 text-xs font-medium hover:bg-destructive/10"
          >
            Retry
          </button>
        </div>
      ) : null}

      {feedbackBanner ? (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-foreground sm:px-4"
        >
          <span className="min-w-0 flex-1 break-words sm:truncate">{feedbackBanner}</span>
          <button
            type="button"
            onClick={() => setFeedbackBanner(null)}
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left column: Share selector, project binding, search, tree */}
        <aside
          aria-label="Vault navigation"
          className={
            mobilePane === "note"
              ? "hidden min-h-0 w-full flex-col bg-card/50 md:flex md:w-64 md:shrink-0 md:border-r md:border-border lg:w-72"
              : "flex min-h-0 w-full flex-col bg-card/50 md:flex md:w-64 md:shrink-0 md:border-r md:border-border lg:w-72"
          }
        >
          {mobilePane === "tree" && (loadedNote || creatingNote) ? (
            <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2 md:hidden">
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                {creatingNote ? "New note (draft)" : loadedNote?.path}
              </span>
              <button
                type="button"
                onClick={() => setMobilePane("note")}
                className="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-background px-2 py-1 text-xs font-medium text-foreground hover:bg-muted"
              >
                {creatingNote ? "Back to draft" : "Back to note"}
                <BbIcon name="ChevronRight" className="size-3.5" aria-hidden />
              </button>
            </div>
          ) : null}
          <div className="space-y-2 border-b border-border p-3">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="tr-share-select" className="text-xs font-medium text-muted-foreground">
              Share
            </label>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleStartNewNote}
                disabled={!selectedShareId}
                className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
              >
                <BbIcon name="Plus" className="size-3" aria-hidden />
                New note
              </button>
              <button
                type="button"
                onClick={() => void handleSync()}
                disabled={syncing}
                aria-label="Sync vault"
                className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
              >
                <BbIcon name="ArrowReloadHorizontal" className="size-3" aria-hidden />
                {syncing ? "Syncing…" : "Sync"}
              </button>
            </div>
          </div>

          <select
            id="tr-share-select"
            aria-label="Share"
            value={selectedShareId}
            onChange={(e) => void handleShareChange(e.target.value)}
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground"
          >
            {shares.length === 0 ? (
              <option value="">No shares available</option>
            ) : (
              shares.map((share) => {
                const boundTag =
                  binding && binding.shareId === share.shareId ? " (Bound)" : "";
                return (
                  <option key={share.shareId} value={share.shareId}>
                    {share.name}
                    {boundTag}
                  </option>
                );
              })
            )}
          </select>

          {/* Project binding control */}
          {effectiveProjectId ? (
            <div className="rounded-md border border-border bg-muted/30 p-2 text-xs">
              <div className="flex items-center justify-between gap-1">
                <span className="truncate text-muted-foreground">
                  Project: <strong className="text-foreground">{activeProjectName}</strong>
                </span>
                {isSelectedShareBound ? (
                  <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                    Bound
                  </span>
                ) : null}
              </div>
              {!bbContext.projectId && availableProjects.length > 1 ? (
                <select
                  aria-label="BB Project"
                  value={effectiveProjectId}
                  onChange={(e) => setTargetProjectId(e.target.value)}
                  className="mt-1.5 w-full rounded border border-border bg-background px-1.5 py-1 text-xs"
                >
                  {availableProjects.map((proj) => (
                    <option key={proj.id} value={proj.id}>
                      {proj.name}
                    </option>
                  ))}
                </select>
              ) : null}
              <div className="mt-1.5 flex items-center gap-1">
                <input
                  type="text"
                  aria-label="Default folder"
                  value={defaultFolderInput}
                  onChange={(e) => setDefaultFolderInput(e.target.value)}
                  placeholder="Default folder (optional)"
                  className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-1 text-xs"
                />
                <button
                  type="button"
                  onClick={() => void handleBindProject()}
                  disabled={bindingSaving || !selectedShareId}
                  className="shrink-0 rounded border border-border bg-background px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
                >
                  {bindingSaving
                    ? "Saving…"
                    : isSelectedShareBound
                      ? "Update binding"
                      : "Bind project"}
                </button>
              </div>
            </div>
          ) : null}

          {/* Search input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSearchSubmit(searchQuery);
            }}
            className="flex items-center gap-1"
          >
            <input
              type="search"
              aria-label="Search vault"
              value={searchQuery}
              onChange={(e) => {
                const next = e.target.value;
                setSearchQuery(next);
                if (!next.trim()) setSearchResults(null);
              }}
              placeholder="Search notes…"
              className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs"
            />
            <button
              type="submit"
              disabled={searching || !searchQuery.trim()}
              className="rounded-md border border-border bg-background px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
            >
              {searching ? "…" : "Search"}
            </button>
          </form>
        </div>

        {(sharesFromCache || filesFromCache) && errorBanner ? (
          <div className="border-b border-border bg-muted/50 px-3 py-1.5 text-[11px] text-muted-foreground">
            Showing cached index (Control Plane unavailable)
          </div>
        ) : null}

        {/* File tree or search results */}
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {searchResults !== null ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between px-1 pb-1 text-[11px] text-muted-foreground">
                <span>
                  {searchResults.length} result{searchResults.length === 1 ? "" : "s"}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setSearchResults(null);
                  }}
                  className="underline hover:text-foreground"
                >
                  Clear
                </button>
              </div>
              {searchResults.length === 0 ? (
                <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                  No matching notes found.
                </p>
              ) : (
                searchResults.map((hit) => (
                  <button
                    key={`${hit.shareId}:${hit.path}`}
                    type="button"
                    onClick={() => void openNote(hit.shareId, hit.path)}
                    className="block w-full rounded-md border border-transparent px-2 py-1.5 text-left hover:border-border hover:bg-muted/60"
                  >
                    <div className="truncate text-xs font-medium text-foreground">{hit.path}</div>
                    {hit.snippet ? (
                      <div className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
                        {hit.snippet}
                      </div>
                    ) : null}
                  </button>
                ))
              )}
            </div>
          ) : shares.length === 0 ? (
            <div className="p-4 text-center text-xs text-muted-foreground">
              <p>No shares loaded yet.</p>
              <button
                type="button"
                onClick={() => void handleSync()}
                className="mt-2 rounded border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
              >
                Sync shares
              </button>
            </div>
          ) : vaultTree.length === 0 ? (
            <div className="p-4 text-center text-xs text-muted-foreground">
              <p>This share has no files yet.</p>
              <button
                type="button"
                onClick={handleStartNewNote}
                className="mt-2 rounded border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
              >
                Create first note
              </button>
            </div>
          ) : (
            <VaultTreeItems
              nodes={vaultTree}
              depth={0}
              expandedFolders={expandedFolders}
              selectedPath={loadedNote?.path ?? null}
              onToggleFolder={(folderPath) => {
                setExpandedFolders((prev) => {
                  const next = new Set(prev);
                  if (next.has(folderPath)) next.delete(folderPath);
                  else next.add(folderPath);
                  return next;
                });
              }}
              onSelectFile={(path) => {
                if (selectedShareId) void openNote(selectedShareId, path);
              }}
            />
          )}
        </div>

        {/* Footer status + Disconnect */}
        <div className="space-y-1.5 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
          <div className="flex items-center justify-between gap-2">
            <span
              data-testid="tr-connected-status"
              title={`${status?.connected === false ? "Unavailable" : "Connected"} · ${formatConnectedIdentity(status)}`}
              className="min-w-0 truncate text-foreground"
            >
              {status?.connected === false ? "Unavailable" : "Connected"} ·{" "}
              {formatConnectedIdentity(status)}
            </span>
            <button
              type="button"
              disabled={disconnecting}
              onClick={() => void handleDisconnect()}
              className="shrink-0 rounded border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted disabled:opacity-50"
            >
              {disconnecting ? "Disconnecting…" : "Disconnect"}
            </button>
          </div>
          <div>
            {status?.lastSyncAt ? `Last sync: ${formatTimestamp(status.lastSyncAt)}` : "Not synced yet"}
          </div>
        </div>
      </aside>

      {/* Right column: Note viewer / editor / create form */}
      <main
        aria-label="Note workspace"
        className={
          mobilePane === "tree"
            ? "hidden min-w-0 flex-1 flex-col overflow-hidden md:flex"
            : "flex min-w-0 flex-1 flex-col overflow-hidden"
        }
      >
        {creatingNote ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMobilePane("tree")}
                  aria-label="Show vault tree"
                  className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-1 text-xs font-medium text-foreground hover:bg-muted md:hidden"
                >
                  <BbIcon name="ArrowLeft" className="size-3.5" aria-hidden />
                  Vault
                </button>
                <h2 className="text-sm font-semibold">New note</h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCreatingNote(false);
                  if (!loadedNote) setMobilePane("tree");
                }}
                className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
              >
                Cancel
              </button>
            </div>
            <div>
              <label htmlFor="tr-new-note-path" className="block text-xs font-medium text-muted-foreground">
                Relative path
              </label>
              <input
                id="tr-new-note-path"
                aria-label="New note path"
                type="text"
                value={newNotePath}
                onChange={(e) => setNewNotePath(e.target.value)}
                placeholder="notes/architecture.md"
                className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
            <div className="flex min-h-0 flex-1 flex-col">
              <label htmlFor="tr-new-note-body" className="block text-xs font-medium text-muted-foreground">
                Markdown content
              </label>
              <textarea
                id="tr-new-note-body"
                aria-label="New note content"
                value={newNoteContent}
                onChange={(e) => setNewNoteContent(e.target.value)}
                rows={14}
                className="mt-1 min-h-[220px] w-full flex-1 rounded-md border border-border bg-background p-3 font-mono text-xs"
              />
            </div>
            {newNoteError ? (
              <div role="alert" className="text-xs text-destructive">
                {newNoteError}
              </div>
            ) : null}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCreateNoteSubmit()}
                disabled={savingNote}
                className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                {savingNote ? "Creating…" : "Create note"}
              </button>
            </div>
          </div>
        ) : loadingNote ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center border-b border-border bg-card/30 px-3 py-2 md:hidden">
              <button
                type="button"
                onClick={() => setMobilePane("tree")}
                aria-label="Show vault tree"
                className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-1 text-xs font-medium text-foreground hover:bg-muted"
              >
                <BbIcon name="ArrowLeft" className="size-3.5" aria-hidden />
                Vault
              </button>
            </div>
            <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
              Loading note…
            </div>
          </div>
        ) : !loadedNote ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
            <BbIcon name="FileText" className="size-8 opacity-40" aria-hidden />
            <p>Select a note from the vault tree or create a new one.</p>
            <button
              type="button"
              onClick={() => setMobilePane("tree")}
              className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted md:hidden"
            >
              <BbIcon name="ArrowLeft" className="size-3.5" aria-hidden />
              Browse vault
            </button>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* Note toolbar */}
            <header className="flex flex-col gap-2 border-b border-border bg-card/30 px-3 py-2.5 sm:px-4 md:flex-row md:flex-wrap md:items-center md:justify-between">
              <div className="min-w-0 max-w-full flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setMobilePane("tree")}
                    aria-label="Show vault tree"
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-background px-2 py-1 text-xs font-medium text-foreground hover:bg-muted md:hidden"
                  >
                    <BbIcon name="ArrowLeft" className="size-3.5" aria-hidden />
                    Vault
                  </button>
                  <h2
                    title={loadedNote.path}
                    className="min-w-0 flex-1 truncate font-mono text-sm font-semibold text-foreground"
                  >
                    {loadedNote.path}
                  </h2>
                  {isDirty ? (
                    <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                      Unsaved changes
                    </span>
                  ) : null}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                  <span>{formatBytes(loadedNote.size)}</span>
                  <span>Updated: {formatTimestamp(loadedNote.updatedAt)}</span>
                  <span className="font-mono">sha: {loadedNote.sha256.slice(0, 8)}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <div className="inline-flex rounded-md border border-border bg-background p-0.5 text-xs">
                  <button
                    type="button"
                    aria-pressed={editorMode === "preview"}
                    onClick={() => setEditorMode("preview")}
                    className={
                      editorMode === "preview"
                        ? "rounded px-2 py-1 font-medium bg-accent text-accent-foreground"
                        : "rounded px-2 py-1 text-muted-foreground hover:text-foreground"
                    }
                  >
                    Preview
                  </button>
                  <button
                    type="button"
                    aria-pressed={editorMode === "edit"}
                    onClick={() => setEditorMode("edit")}
                    className={
                      editorMode === "edit"
                        ? "rounded px-2 py-1 font-medium bg-accent text-accent-foreground"
                        : "rounded px-2 py-1 text-muted-foreground hover:text-foreground"
                    }
                  >
                    Edit
                  </button>
                </div>

                {editorMode === "edit" || isDirty ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleSaveNote(false)}
                      disabled={savingNote || !isDirty}
                      className="rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                    >
                      {savingNote ? "Saving…" : "Save"}
                    </button>
                    {isDirty ? (
                      <button
                        type="button"
                        onClick={() => {
                          setDraftContent(loadedNote.content);
                          setConflict(null);
                        }}
                        className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground hover:bg-muted"
                      >
                        Discard
                      </button>
                    ) : null}
                  </>
                ) : null}

                <button
                  type="button"
                  onClick={() => void handleCopyWebUrl()}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-muted"
                >
                  <BbIcon name="Copy" className="size-3" aria-hidden />
                  Copy Web Share URL
                </button>

                <button
                  type="button"
                  onClick={handleOpenInThread}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-muted"
                >
                  <BbIcon name="MessageSquare" className="size-3" aria-hidden />
                  Open in Thread
                </button>

                {confirmDeleteOpen ? (
                  <div className="inline-flex items-center gap-1 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-xs">
                    <span className="text-destructive">Delete?</span>
                    <button
                      type="button"
                      onClick={() => void handleDeleteNote()}
                      disabled={deletingNote}
                      className="font-medium text-destructive underline"
                    >
                      {deletingNote ? "Deleting…" : "Confirm"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteOpen(false)}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteOpen(true)}
                    aria-label="Delete note"
                    className="rounded-md border border-border bg-background px-2 py-1 text-xs text-destructive hover:bg-destructive/10"
                  >
                    Delete
                  </button>
                )}
              </div>
            </header>

            {/* Conflict warning banner */}
            {conflict ? (
              <div
                role="alert"
                className="border-b border-destructive/30 bg-destructive/10 px-3 py-2.5 text-xs text-destructive sm:px-4 sm:py-3"
              >
                <div className="font-semibold">Save conflict detected</div>
                <p className="mt-1 break-words">{conflict.message}</p>
                <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11px]">
                  <span>Local sha256: {loadedNote.sha256.slice(0, 12)}</span>
                  {conflict.remoteSha256 ? (
                    <span>Remote sha256: {conflict.remoteSha256.slice(0, 12)}</span>
                  ) : null}
                  {conflict.remoteUpdatedAt ? (
                    <span>Remote updated: {formatTimestamp(conflict.remoteUpdatedAt)}</span>
                  ) : null}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleReloadRemote()}
                    className="rounded border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
                  >
                    Reload remote
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveNote(true)}
                    disabled={savingNote}
                    className="rounded bg-destructive px-2.5 py-1 text-xs font-medium text-destructive-foreground hover:opacity-90 disabled:opacity-50"
                  >
                    Force overwrite
                  </button>
                  <button
                    type="button"
                    onClick={() => setConflict(null)}
                    className="text-xs underline"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ) : null}

            {/* Note body */}
            {editorMode === "edit" ? (
              <div className="flex min-h-0 flex-1 flex-col p-3 sm:p-4">
                <textarea
                  aria-label="Note content"
                  value={draftContent}
                  onChange={(e) => setDraftContent(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                      e.preventDefault();
                      if (isDirty && !savingNote) {
                        void handleSaveNote(false);
                      }
                    }
                  }}
                  className="min-h-0 w-full flex-1 resize-none rounded-md border border-border bg-background p-3 font-mono text-xs leading-relaxed text-foreground focus:outline-none"
                />
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-x-auto overflow-y-auto p-3 sm:p-5">
                <div className="mx-auto w-full min-w-0 max-w-3xl break-words">
                  <Markdown content={draftContent} className="min-w-0 max-w-full break-words" />
                </div>
              </div>
            )}
          </div>
        )}
      </main>
      </div>
    </div>
  );
}

import { useSyncExternalStore } from "react";

export type TeamRelayOverlayModal =
  | {
      kind: "save-note";
      threadId: string | null;
      projectId: string | null;
      content: string;
      isSelection: boolean;
      sourceRole?: "assistant" | "user";
    }
  | {
      kind: "search";
      threadId: string | null;
      projectId: string | null;
    };

export interface TeamRelayOverlaySnapshot {
  modal: TeamRelayOverlayModal | null;
  syncRequestSeq: number;
}

let snapshot: TeamRelayOverlaySnapshot = {
  modal: null,
  syncRequestSeq: 0,
};

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function openSaveNoteModal(params: {
  threadId: string | null;
  projectId: string | null;
  content: string;
  isSelection?: boolean;
  sourceRole?: "assistant" | "user";
}): void {
  snapshot = {
    ...snapshot,
    modal: {
      kind: "save-note",
      threadId: params.threadId,
      projectId: params.projectId,
      content: params.content,
      isSelection: params.isSelection ?? false,
      sourceRole: params.sourceRole,
    },
  };
  emit();
}

export function openSearchModal(params: {
  threadId: string | null;
  projectId: string | null;
}): void {
  snapshot = {
    ...snapshot,
    modal: {
      kind: "search",
      threadId: params.threadId,
      projectId: params.projectId,
    },
  };
  emit();
}

export function closeOverlayModal(): void {
  if (snapshot.modal === null) return;
  snapshot = {
    ...snapshot,
    modal: null,
  };
  emit();
}

export function requestVaultSync(): void {
  snapshot = {
    ...snapshot,
    syncRequestSeq: snapshot.syncRequestSeq + 1,
  };
  emit();
}

export function resetOverlayStore(): void {
  snapshot = {
    modal: null,
    syncRequestSeq: 0,
  };
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): TeamRelayOverlaySnapshot {
  return snapshot;
}

export function useTeamRelayOverlayState(): TeamRelayOverlaySnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

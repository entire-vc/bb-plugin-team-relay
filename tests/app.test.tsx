// @vitest-environment jsdom
import {
  loadPluginApp,
  renderSlot,
  type PluginRpcTestHandlers,
} from "@get-bb/plugin-sdk/testing/app";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  LinkedNoteDto,
  TeamRelayRpcContract,
  TrFileDto,
  TrProjectBindingDto,
  TrShareDto,
} from "../src/contracts";
import { resetOverlayStore } from "../src/ui/overlay-store";
import {
  buildNoteWithThreadFrontmatter,
  buildVaultTree,
  decodeNavSubPath,
  encodeNavSubPath,
  suggestNotePath,
  validateClientRelativePath,
} from "../src/ui/vault-utils";

interface CapturedWithCommands {
  commandPaletteActions?: Array<{
    id: string;
    title: string;
    run: (ctx: {
      threadId: string | null;
      projectId: string | null;
      experimental_panel: {
        openTab: () => boolean;
        getTabs: () => { open: boolean; selectedKey: null; tabs: [] };
        selectTab: () => boolean;
        closeTab: () => boolean;
        toggleTab: () => boolean;
        close: () => boolean;
      };
    }) => void | Promise<void>;
  }>;
}

function makeFakePanelController() {
  return {
    openTab: () => false,
    getTabs: () => ({ open: false, selectedKey: null, tabs: [] as [] }),
    selectTab: () => false,
    closeTab: () => false,
    toggleTab: () => false,
    close: () => false,
  };
}

function makeBaseRpc(
  overrides: Partial<PluginRpcTestHandlers<TeamRelayRpcContract>> = {},
): PluginRpcTestHandlers<TeamRelayRpcContract> {
  const shares: TrShareDto[] = [
    {
      shareId: "share-alpha",
      name: "Alpha Vault",
      kind: "folder",
      slug: "alpha-vault",
      webUrl: "https://docs.entire.vc/alpha-vault",
      visibility: "public",
      scopes: ["read", "write"],
      fileCount: 2,
      syncedAt: 1_764_000_000_000,
    },
    {
      shareId: "share-beta",
      name: "Beta Docs",
      kind: "folder",
      slug: null,
      webUrl: null,
      visibility: "private",
      scopes: ["read", "write"],
      fileCount: 1,
      syncedAt: 1_764_000_000_000,
    },
  ];

  const filesByShare: Record<string, TrFileDto[]> = {
    "share-alpha": [
      {
        shareId: "share-alpha",
        path: "notes/architecture.md",
        size: 120,
        sha256: "sha-arch-1",
        updatedAt: "2026-11-25T10:00:00Z",
        snippet: "Architecture overview and system goals",
      },
      {
        shareId: "share-alpha",
        path: "README.md",
        size: 64,
        sha256: "sha-readme-1",
        updatedAt: "2026-11-25T09:00:00Z",
        snippet: "Vault root readme",
      },
    ],
    "share-beta": [
      {
        shareId: "share-beta",
        path: "specs/plan.md",
        size: 80,
        sha256: "sha-plan-1",
        updatedAt: "2026-11-25T11:00:00Z",
        snippet: "Release plan",
      },
    ],
  };

  let binding: TrProjectBindingDto | null = {
    bbProjectId: "proj-1",
    shareId: "share-alpha",
    shareName: "Alpha Vault",
    defaultFolder: "notes",
    updatedAt: 1_764_000_000_000,
  };

  let linkedNotes: LinkedNoteDto[] = [
    {
      shareId: "share-alpha",
      path: "notes/architecture.md",
      title: "Architecture",
      linkedAt: "2026-11-25T12:00:00Z",
    },
  ];

  const defaults: PluginRpcTestHandlers<TeamRelayRpcContract> = {
    status: () => ({
      configured: true,
      connected: true,
      cpUrl: "https://cp.tr.entire.vc",
      accountEmail: "alice@entire.vc",
      defaultShareId: "share-alpha",
      writeApprovalMode: "ask-on-overwrite",
      sharesCount: shares.length,
      filesCount: 3,
      lastSyncAt: 1_764_000_000_000,
      lastError: null,
    }),
    startDeviceConnect: (input) => {
      const cpUrl = input?.cpUrl?.trim() || "https://cp.tr.entire.vc";
      return {
        sessionId: "session-default-1",
        cpUrl,
        userCode: "ABCD-1234",
        verificationUri: `${cpUrl}/connect`,
        verificationUriComplete: `${cpUrl}/connect?code=ABCD-1234`,
        expiresIn: 600,
        interval: 1,
      };
    },
    pollDeviceConnect: () => ({
      status: "pending",
      interval: 1,
    }),
    cancelDeviceConnect: () => ({ cancelled: true }),
    connectWithKey: (input) => ({
      configured: true,
      connected: true,
      cpUrl: input.cpUrl?.trim() || "https://cp.tr.entire.vc",
      sharesCount: shares.length,
    }),
    disconnect: () => ({
      disconnected: true,
      revokedKeys: 1,
    }),
    listShares: () => ({
      shares,
      errors: {},
      fromCache: false,
    }),
    listFiles: (input) => {
      const shareId = input?.shareId ?? "share-alpha";
      return {
        shareId,
        files: filesByShare[shareId] ?? [],
        fromCache: false,
      };
    },
    searchFiles: (input) => {
      const all = Object.values(filesByShare).flat();
      const q = input.query.toLowerCase();
      return {
        results: all.filter(
          (f) =>
            (!input.shareId || f.shareId === input.shareId) &&
            (f.path.toLowerCase().includes(q) || (f.snippet ?? "").toLowerCase().includes(q)),
        ),
      };
    },
    readFile: (input) => ({
      shareId: input.shareId ?? "share-alpha",
      path: input.path,
      content: `# ${input.path}\n\nInitial body content.`,
      sha256: "sha-arch-1",
      size: 120,
      updatedAt: "2026-11-25T10:00:00Z",
      mime: "text/markdown",
    }),
    upsertFile: (input) => ({
      shareId: input.shareId ?? "share-alpha",
      path: input.path,
      sha256: "sha-saved-2",
      size: new TextEncoder().encode(input.content).byteLength,
      updatedAt: "2026-11-25T13:00:00Z",
      created: Boolean(input.ifNotExists),
    }),
    deleteFile: (input) => ({
      deleted: true,
      shareId: input.shareId ?? "share-alpha",
      path: input.path,
      sha256: input.expectedSha256 ?? "sha-arch-1",
    }),
    getWebShareUrl: (input) => {
      const shareId = input.shareId ?? "share-alpha";
      if (shareId === "share-beta") {
        return {
          shareId,
          path: input.path ?? null,
          webUrl: null,
          webSlug: null,
          published: false,
        };
      }
      return {
        shareId,
        path: input.path ?? null,
        webUrl: `https://docs.entire.vc/alpha-vault/${input.path ?? ""}`,
        webSlug: "alpha-vault",
        published: true,
      };
    },
    getProjectBinding: ({ projectId }) => ({
      binding: binding && binding.bbProjectId === projectId ? binding : null,
    }),
    setProjectBinding: (input) => {
      binding = {
        bbProjectId: input.projectId,
        shareId: input.shareId,
        shareName: input.shareName ?? null,
        defaultFolder: input.defaultFolder ?? "",
        updatedAt: 1_764_000_100_000,
      };
      return { binding };
    },
    syncNow: () => ({
      syncedAt: 1_764_000_200_000,
      sharesCount: shares.length,
      filesCount: 3,
      changed: true,
      errors: {},
    }),
    linkNoteToThread: (input) => {
      linkedNotes = [
        {
          shareId: input.shareId,
          path: input.path,
          title: input.title ?? null,
          linkedAt: "2026-11-25T13:10:00Z",
        },
        ...linkedNotes.filter(
          (n) => !(n.shareId === input.shareId && n.path === input.path),
        ),
      ];
      return { threadId: input.threadId, notes: linkedNotes };
    },
    getThreadNotes: ({ threadId }) => ({
      threadId,
      notes: linkedNotes,
    }),
  };

  return { ...defaults, ...overrides };
}

beforeEach(() => {
  resetOverlayStore();
});

afterEach(() => {
  cleanup();
  resetOverlayStore();
});

describe("vault UI pure helpers", () => {
  it("builds sorted folder/file trees and encodes/decodes deep-link subPaths", () => {
    const tree = buildVaultTree([
      { shareId: "s1", path: "zeta.md", size: 10, sha256: null, updatedAt: null, snippet: null },
      { shareId: "s1", path: "docs/b.md", size: 10, sha256: null, updatedAt: null, snippet: null },
      { shareId: "s1", path: "docs/a.md", size: 10, sha256: null, updatedAt: null, snippet: null },
    ]);
    expect(tree[0]?.kind).toBe("folder");
    expect(tree[0]?.name).toBe("docs");
    if (tree[0]?.kind === "folder") {
      expect(tree[0].children.map((c) => c.name)).toEqual(["a.md", "b.md"]);
    }
    expect(tree[1]?.kind).toBe("file");
    expect(tree[1]?.name).toBe("zeta.md");

    const encoded = encodeNavSubPath("share-1", "notes/my file.md");
    expect(encoded).toBe("share-1/notes/my file.md");
    expect(decodeNavSubPath("share-1/notes/my%20file.md")).toEqual({
      shareId: "share-1",
      path: "notes/my file.md",
    });
  });

  it("suggests note paths and injects/merges source_bb_thread frontmatter safely", () => {
    const fixedDate = new Date("2026-11-25T15:00:00Z");
    expect(suggestNotePath("# Sprint Review Notes\nBody", "meetings", fixedDate)).toBe(
      "meetings/2026-11-25-sprint-review-notes.md",
    );

    const withFm = buildNoteWithThreadFrontmatter("# Hello\nWorld", "th_abc123");
    expect(withFm).toBe("---\nsource_bb_thread: th_abc123\n---\n\n# Hello\nWorld");

    const merged = buildNoteWithThreadFrontmatter(
      "---\ntitle: Existing\nsource_bb_thread: old\n---\nBody",
      "th_new999",
    );
    expect(merged).toContain("title: Existing");
    expect(merged).toContain("source_bb_thread: th_new999");
    expect(merged).not.toContain("source_bb_thread: old");

    expect(validateClientRelativePath("../secret.md")).not.toBeNull();
    expect(validateClientRelativePath("/abs.md")).not.toBeNull();
    expect(validateClientRelativePath("notes/ok.md")).toBeNull();
  });
});

describe("bb-plugin-team-relay UI slots & commands (Vitest + jsdom)", () => {
  it("registers navPanel, thread Vault tab, messageAction, pendingInteractions, overlay, and 3 commands", async () => {
    const app = await loadPluginApp(() => import("../src/app"));

    expect(app.navPanels).toHaveLength(1);
    expect(app.navPanels[0]).toMatchObject({
      id: "team-relay",
      title: "Team Relay",
      icon: "team-relay/logo",
      path: "team-relay",
    });

    expect(app.tabs).toHaveLength(1);
    expect(app.tabs[0]).toMatchObject({
      id: "vault",
      title: "Vault",
      icon: "team-relay/logo",
      context: { kind: "thread" },
      availability: "fixed",
    });

    expect(app.messageActions).toHaveLength(1);
    expect(app.messageActions[0]).toMatchObject({
      id: "save-to-team-relay",
      title: "Save to Team Relay",
      icon: "team-relay/logo",
    });

    expect(app.pendingInteractions.map((p) => p.id).sort()).toEqual([
      "tr-delete-confirm",
      "tr-write-confirm",
    ]);

    expect(app.appOverlays).toHaveLength(1);
    expect(app.appOverlays[0]?.id).toBe("team-relay-overlay");

    const commands = (app as unknown as CapturedWithCommands).commandPaletteActions ?? [];
    expect(commands.map((c) => c.title)).toEqual([
      "Team Relay: Search vault",
      "Team Relay: Save note",
      "Team Relay: Sync index",
    ]);
  });

  it("renders unconfigured state cleanly when agentKey is not set", async () => {
    const app = await loadPluginApp(() => import("../src/app"));
    const rpc = makeBaseRpc({
      status: () => ({
        configured: false,
        connected: false,
        cpUrl: "https://cp.tr.entire.vc",
        accountEmail: null,
        defaultShareId: null,
        writeApprovalMode: "ask-on-overwrite",
        sharesCount: 0,
        filesCount: 0,
        lastSyncAt: null,
        lastError: null,
      }),
    });

    const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, { rpc });
    const connectHeading = await slot.findByText("Connect Team Relay");
    expect(connectHeading.parentElement?.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe(
      "team-relay/logo",
    );
    expect(slot.getByRole("button", { name: /Connect with browser/i })).toBeTruthy();
    expect(slot.getByRole("button", { name: /Or connect with Agent Key manually/i })).toBeTruthy();
    expect((slot.getByLabelText("Control Plane URL") as HTMLInputElement).value).toBe(
      "https://cp.tr.entire.vc",
    );
  });

  it("renders error & cached-fallback state when Control Plane is unreachable", async () => {
    const app = await loadPluginApp(() => import("../src/app"));
    const rpc = makeBaseRpc({
      listShares: () => ({
        shares: [
          {
            shareId: "share-alpha",
            name: "Alpha Vault",
            kind: "folder",
            slug: "alpha-vault",
            webUrl: null,
            visibility: "private",
            scopes: ["read"],
            fileCount: 1,
            syncedAt: 1_764_000_000_000,
          },
        ],
        errors: { _sync: "Control Plane request timed out after 10000ms." },
        fromCache: true,
      }),
    });

    const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, { rpc });
    expect(
      await slot.findByText(/Control Plane request timed out/i),
    ).toBeTruthy();
    expect(slot.getByText(/Showing cached index/i)).toBeTruthy();
  });

  it("renders empty share state when share has zero files", async () => {
    const app = await loadPluginApp(() => import("../src/app"));
    const rpc = makeBaseRpc({
      listFiles: (input) => ({
        shareId: input?.shareId ?? "share-alpha",
        files: [],
        fromCache: false,
      }),
    });

    const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, { rpc });
    expect(await slot.findByText("This share has no files yet.")).toBeTruthy();
    expect(slot.getByRole("button", { name: "Create first note" })).toBeTruthy();
  });

  it("supports navPanel share binding, tree, search, edit/preview, conflict check, copy URL, open in thread, create & sync", async () => {
    const app = await loadPluginApp(() => import("../src/app"));
    let conflictOnce = true;

    const rpc = makeBaseRpc({
      readFile: (input) => ({
        shareId: input.shareId ?? "share-alpha",
        path: input.path,
        content: conflictOnce
          ? "# Architecture\n\nVersion 1."
          : "# Architecture\n\nRemote Version 2.",
        sha256: conflictOnce ? "sha-v1" : "sha-remote-v2",
        size: 120,
        updatedAt: conflictOnce ? "2026-11-25T10:00:00Z" : "2026-11-25T12:30:00Z",
        mime: "text/markdown",
      }),
      upsertFile: (input) => {
        if (input.path === "notes/architecture.md" && conflictOnce && input.expectedSha256 === "sha-v1") {
          conflictOnce = false;
          throw new Error("Write conflict (412): sha256 mismatch");
        }
        return {
          shareId: input.shareId ?? "share-alpha",
          path: input.path,
          sha256: "sha-saved-v3",
          size: new TextEncoder().encode(input.content).byteLength,
          updatedAt: "2026-11-25T14:00:00Z",
          created: Boolean(input.ifNotExists),
        };
      },
    });

    const slot = renderSlot(
      app.navPanels[0]!,
      { subPath: "" },
      {
        rpc,
        context: { projectId: "proj-1", threadId: null },
        sidebarThreads: {
          status: "ready",
          projects: [
            {
              id: "proj-1",
              name: "Team Relay",
              isPersonal: false,
              href: "/projects/proj-1",
              settingsHref: "/projects/proj-1/settings",
            },
          ],
          threads: [],
          sections: [],
        },
      },
    );

    // Wait for tree to load and verify bound indicator.
    expect(await slot.findByText("architecture.md")).toBeTruthy();
    const shareSelect = slot.getByLabelText("Share") as HTMLSelectElement;
    expect(shareSelect.options[0]?.textContent).toContain("(Bound)");

    // Open note from tree.
    fireEvent.click(slot.getByText("architecture.md"));
    expect(await slot.findByText("notes/architecture.md")).toBeTruthy();

    // Copy Web Share URL.
    fireEvent.click(slot.getByRole("button", { name: "Copy Web Share URL" }));
    await waitFor(() => {
      expect(slot.inspection.experimental_clipboardWrites).toContainEqual({
        text: "https://docs.entire.vc/alpha-vault/notes/architecture.md",
      });
    });

    // Open in Thread navigates to compose with prefilled prompt.
    fireEvent.click(slot.getByRole("button", { name: "Open in Thread" }));
    expect(
      slot.inspection.navigateCalls.some(
        (call) =>
          call.method === "toCompose" &&
          call.options?.initialPrompt?.includes("notes/architecture.md"),
      ),
    ).toBe(true);

    // Switch to Edit mode, edit content, and hit conflict check on save.
    fireEvent.click(slot.getByRole("button", { name: "Edit" }));
    const editor = slot.getByLabelText("Note content") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "# Architecture\n\nLocal edit." } });
    expect(slot.getByText("Unsaved changes")).toBeTruthy();

    fireEvent.click(slot.getByRole("button", { name: "Save" }));
    expect(await slot.findByText("Save conflict detected")).toBeTruthy();
    expect(slot.getByText(/Remote sha256: sha-remote-v/)).toBeTruthy();

    // Force overwrite uses the freshly fetched remote sha256.
    fireEvent.click(slot.getByRole("button", { name: "Force overwrite" }));
    await waitFor(() => {
      expect(
        slot.inspection.rpcCalls.some(
          (c) =>
            c.method === "upsertFile" &&
            (c.input as { expectedSha256?: string }).expectedSha256 === "sha-remote-v2",
        ),
      ).toBe(true);
    });

    // Switch share and rebind project.
    fireEvent.change(shareSelect, { target: { value: "share-beta" } });
    expect(await slot.findByText("plan.md")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Bind project" }));
    await waitFor(() => {
      expect(
        slot.inspection.rpcCalls.some(
          (c) =>
            c.method === "setProjectBinding" &&
            (c.input as { shareId: string }).shareId === "share-beta",
        ),
      ).toBe(true);
    });

    // Search vault.
    const searchInput = slot.getByLabelText("Search vault");
    fireEvent.change(searchInput, { target: { value: "plan" } });
    fireEvent.submit(searchInput.closest("form")!);
    expect(await slot.findByText("specs/plan.md")).toBeTruthy();

    // Create new note (+ New note).
    fireEvent.click(slot.getByRole("button", { name: "New note" }));
    const pathInput = slot.getByLabelText("New note path");
    fireEvent.change(pathInput, { target: { value: "specs/release.md" } });
    fireEvent.click(slot.getByRole("button", { name: "Create note" }));
    await waitFor(() => {
      expect(
        slot.inspection.rpcCalls.some(
          (c) =>
            c.method === "upsertFile" &&
            (c.input as { path: string; ifNotExists?: boolean }).path === "specs/release.md" &&
            (c.input as { ifNotExists?: boolean }).ifNotExists === true,
        ),
      ).toBe(true);
    });

    // Sync button (stock BB reload glyph) & realtime refresh.
    const syncButton = slot.getByRole("button", { name: "Sync vault" });
    expect(syncButton.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("ArrowReloadHorizontal");
    fireEvent.click(syncButton);
    await waitFor(() => {
      expect(slot.inspection.rpcCalls.some((c) => c.method === "syncNow")).toBe(true);
    });
    const listCountBefore = slot.inspection.rpcCalls.filter((c) => c.method === "listFiles").length;
    await slot.behavior.emitRealtime("vault.updated", { syncedAt: Date.now() });
    await waitFor(() => {
      const listCountAfter = slot.inspection.rpcCalls.filter((c) => c.method === "listFiles").length;
      expect(listCountAfter).toBeGreaterThan(listCountBefore);
    });
  });

  it("renders thread Vault tab with linked notes, project search, inline preview, and Attach to thread", async () => {
    const app = await loadPluginApp(() => import("../src/app"));
    const rpc = makeBaseRpc();

    const rawTab = app.tabs[0]!;
    expect(rawTab.context.kind).toBe("thread");
    expect(rawTab.availability).toBe("fixed");
    const vaultTab = rawTab as Extract<
      (typeof app.tabs)[number],
      { context: { kind: "thread" }; availability: "fixed" }
    >;

    const slot = renderSlot(
      vaultTab,
      { threadId: "th-42", environment: null },
      {
        rpc,
        context: { projectId: "proj-1", threadId: "th-42" },
      },
    );

    // Linked note shown from pluginMetadata.
    expect(await slot.findByText("Architecture")).toBeTruthy();
    // Unlinked note in project share has Attach to thread button.
    expect(await slot.findByText("README.md")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Attach to thread" }));
    await waitFor(() => {
      expect(
        slot.inspection.rpcCalls.some(
          (c) =>
            c.method === "linkNoteToThread" &&
            (c.input as { threadId: string; path: string }).threadId === "th-42" &&
            (c.input as { path: string }).path === "README.md",
        ),
      ).toBe(true);
    });

    // Quick search & inline preview without leaving chat.
    const searchInput = slot.getByLabelText("Search project vault");
    fireEvent.change(searchInput, { target: { value: "architecture" } });
    fireEvent.submit(searchInput.closest("form")!);
    const viewButtons = await slot.findAllByRole("button", { name: "View" });
    fireEvent.click(viewButtons[0]!);
    expect(await slot.findByText(/Initial body content/i)).toBeTruthy();
    expect(slot.inspection.navigateCalls).toHaveLength(0);
  });

  it("opens Save to Team Relay dialog from messageAction with source_bb_thread frontmatter (full reply and selection)", async () => {
    const app = await loadPluginApp(() => import("../src/app"));
    const rpc = makeBaseRpc();

    const overlaySlot = renderSlot(
      app.appOverlays[0]!,
      {},
      {
        rpc,
        context: { projectId: "proj-1", threadId: "th-99" },
      },
    );

    // Invoke messageAction with selectedText.
    await act(async () => {
      await app.messageActions[0]!.run({
        threadId: "th-99",
        message: {
          id: "msg-1",
          threadId: "th-99",
          role: "assistant",
          text: "# Full Assistant Reply\n\nLots of details.",
          sourceSeqEnd: 5,
          experimental_messageSeq: 5,
        },
        selectedText: "# Key Decision\n\nUse SQLite FTS5.",
        experimental_panel: makeFakePanelController(),
        composer: null,
      });
    });

    const saveDialog = await overlaySlot.findByRole("dialog", { name: "Save to Team Relay" });
    expect(saveDialog.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("team-relay/logo");
    expect(overlaySlot.getByText("Selection")).toBeTruthy();

    await waitFor(() => {
      const pathInput = overlaySlot.getByLabelText("Note path") as HTMLInputElement;
      expect(pathInput.value).toMatch(/^notes\/\d{4}-\d{2}-\d{2}-key-decision\.md$/u);
    });

    const contentArea = overlaySlot.getByLabelText("Save note content") as HTMLTextAreaElement;
    expect(contentArea.value).toContain("source_bb_thread: th-99");
    expect(contentArea.value).toContain("Use SQLite FTS5.");

    fireEvent.click(overlaySlot.getByRole("button", { name: "Save to Team Relay" }));
    await waitFor(() => {
      const upsertCall = overlaySlot.inspection.rpcCalls.find((c) => c.method === "upsertFile");
      expect(upsertCall).toBeDefined();
      const input = upsertCall!.input as {
        shareId: string;
        path: string;
        content: string;
        threadId?: string;
      };
      expect(input.shareId).toBe("share-alpha");
      expect(input.threadId).toBe("th-99");
      expect(input.content).toContain("source_bb_thread: th-99");
    });
  });

  it("renders pendingInteraction approval cards for tr_upsert_file overwrite and tr_delete_file", async () => {
    const app = await loadPluginApp(() => import("../src/app"));
    const writeSlotDef = app.pendingInteractions.find((p) => p.id === "tr-write-confirm")!;
    const deleteSlotDef = app.pendingInteractions.find((p) => p.id === "tr-delete-confirm")!;

    const approveSubmit = vi.fn(async () => {});
    const cancelFn = vi.fn(async () => {});

    const writeSlot = renderSlot(writeSlotDef, {
      interaction: {
        id: "int-1",
        threadId: "th-1",
        title: "Approve overwrite of notes/plan.md",
        payload: {
          operation: "overwrite",
          shareId: "share-alpha",
          path: "notes/plan.md",
          summary: "Update Q4 goals",
          existingSize: 120,
          newSize: 240,
          existingSha256: "abcdef1234567890",
          diffPreview: "- Old goal\n+ New goal",
          linesAdded: 1,
          linesRemoved: 1,
        },
        createdAt: Date.now(),
        expiresAt: null,
      },
      submit: approveSubmit,
      cancel: cancelFn,
    });

    expect(writeSlot.getByText("share-alpha")).toBeTruthy();
    expect(writeSlot.getByText("notes/plan.md")).toBeTruthy();
    expect(writeSlot.getByText("overwrite")).toBeTruthy();
    expect(writeSlot.getByText(/120 B → 240 B \(\+120 B\)/)).toBeTruthy();
    expect(writeSlot.getByText("+ New goal")).toBeTruthy();
    expect(writeSlot.getByText("Update Q4 goals")).toBeTruthy();

    fireEvent.click(writeSlot.getByRole("button", { name: "Approve" }));
    await waitFor(() => {
      expect(approveSubmit).toHaveBeenCalledWith({ approved: true, decision: "approve" });
    });

    writeSlot.lifecycle.unmount();

    const rejectSubmit = vi.fn(async () => {});
    const deleteSlot = renderSlot(deleteSlotDef, {
      interaction: {
        id: "int-2",
        threadId: "th-1",
        title: "Approve deletion of notes/obsolete.md",
        payload: {
          operation: "delete",
          shareId: "share-alpha",
          path: "notes/obsolete.md",
          expectedSha256: "deadbeef12345678",
          existingSize: 512,
          reason: "Superseded by v2",
        },
        createdAt: Date.now(),
        expiresAt: null,
      },
      submit: rejectSubmit,
      cancel: cancelFn,
    });

    expect(deleteSlot.getByText("delete")).toBeTruthy();
    expect(deleteSlot.getByText("notes/obsolete.md")).toBeTruthy();
    expect(deleteSlot.getByText("Superseded by v2")).toBeTruthy();

    fireEvent.click(deleteSlot.getByRole("button", { name: "Reject" }));
    await waitFor(() => {
      expect(rejectSubmit).toHaveBeenCalledWith({ approved: false, decision: "reject" });
    });
  });

  it("executes all 3 command palette commands (Search vault, Save note, Sync index)", async () => {
    const app = await loadPluginApp(() => import("../src/app"));
    const commands = (app as unknown as CapturedWithCommands).commandPaletteActions ?? [];
    const rpc = makeBaseRpc();

    const overlaySlot = renderSlot(
      app.appOverlays[0]!,
      {},
      {
        rpc,
        context: { projectId: "proj-1", threadId: "th-cmd" },
      },
    );

    const ctx = {
      threadId: "th-cmd",
      projectId: "proj-1",
      experimental_panel: makeFakePanelController(),
    };

    // 1. Search vault command
    const searchCmd = commands.find((c) => c.id === "search-vault")!;
    await act(async () => {
      await searchCmd.run(ctx);
    });
    expect(
      await overlaySlot.findByRole("dialog", { name: "Search Team Relay vault" }),
    ).toBeTruthy();
    const qInput = overlaySlot.getByLabelText("Vault search query");
    fireEvent.change(qInput, { target: { value: "architecture" } });
    fireEvent.submit(qInput.closest("form")!);
    expect(await overlaySlot.findByText("notes/architecture.md")).toBeTruthy();
    fireEvent.click(overlaySlot.getByRole("button", { name: "Close" }));

    // 2. Save note command
    const saveCmd = commands.find((c) => c.id === "save-note")!;
    await act(async () => {
      await saveCmd.run(ctx);
    });
    expect(await overlaySlot.findByRole("dialog", { name: "Save to Team Relay" })).toBeTruthy();
    fireEvent.click(overlaySlot.getByRole("button", { name: "Cancel" }));

    // 3. Sync index command
    const syncCmd = commands.find((c) => c.id === "sync-index")!;
    await act(async () => {
      await syncCmd.run(ctx);
    });
    expect(await overlaySlot.findByText(/Team Relay synced 2 share\(s\), 3 file\(s\)/)).toBeTruthy();
    expect(overlaySlot.inspection.rpcCalls.some((c) => c.method === "syncNow")).toBe(true);
  });

  it("switches cleanly between vault tree and full-width note workspace for narrow viewports", async () => {
    const app = await loadPluginApp(() => import("../src/app"));
    const rpc = makeBaseRpc();

    const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, { rpc });
    expect(await slot.findByText("architecture.md")).toBeTruthy();

    const rootEl = slot.container.querySelector("[data-mobile-pane]") as HTMLElement;
    const asideEl = slot.getByLabelText("Vault navigation");
    const mainEl = slot.getByLabelText("Note workspace");

    // Starts on tree pane at full mobile width; desktop retains side-by-side layout via md:flex.
    expect(rootEl.getAttribute("data-mobile-pane")).toBe("tree");
    expect(asideEl.classList.contains("w-full")).toBe(true);
    expect(asideEl.classList.contains("md:w-64")).toBe(true);
    expect(asideEl.classList.contains("lg:w-72")).toBe(true);
    expect(asideEl.classList.contains("hidden")).toBe(false);
    expect(mainEl.classList.contains("hidden")).toBe(true);
    expect(mainEl.classList.contains("md:flex")).toBe(true);

    // Opening a note switches mobile pane to full-width note workspace and hides aside on <md.
    fireEvent.click(slot.getByText("architecture.md"));
    expect(await slot.findByText("notes/architecture.md")).toBeTruthy();
    expect(rootEl.getAttribute("data-mobile-pane")).toBe("note");
    expect(asideEl.classList.contains("hidden")).toBe(true);
    expect(asideEl.classList.contains("md:flex")).toBe(true);
    expect(mainEl.classList.contains("hidden")).toBe(false);

    // Edit note without saving, return to vault tree, and jump back without losing draft.
    fireEvent.click(slot.getByRole("button", { name: "Edit" }));
    const editor = slot.getByLabelText("Note content") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "# Architecture\n\nMobile draft." } });

    fireEvent.click(slot.getByRole("button", { name: "Show vault tree" }));
    expect(rootEl.getAttribute("data-mobile-pane")).toBe("tree");
    const backToNoteBtn = slot.getByRole("button", { name: /Back to note/i });
    fireEvent.click(backToNoteBtn);
    expect(rootEl.getAttribute("data-mobile-pane")).toBe("note");
    expect((slot.getByLabelText("Note content") as HTMLTextAreaElement).value).toBe(
      "# Architecture\n\nMobile draft.",
    );

    // Deleting the loaded note returns mobile view to the vault tree and keeps status banner visible.
    fireEvent.click(slot.getByRole("button", { name: "Delete note" }));
    fireEvent.click(slot.getByRole("button", { name: "Confirm" }));
    await waitFor(() => {
      expect(rootEl.getAttribute("data-mobile-pane")).toBe("tree");
    });
    expect(slot.getByText("Deleted notes/architecture.md.")).toBeTruthy();

    // New note opens full-width on mobile; cancelling with no loaded note returns to tree.
    fireEvent.click(slot.getByRole("button", { name: "New note" }));
    expect(rootEl.getAttribute("data-mobile-pane")).toBe("note");
    fireEvent.click(slot.getByRole("button", { name: "Cancel" }));
    expect(rootEl.getAttribute("data-mobile-pane")).toBe("tree");

    // Deep-linking to a note starts directly in the note workspace on mobile.
    slot.lifecycle.unmount();
    const deepSlot = renderSlot(
      app.navPanels[0]!,
      { subPath: "share-alpha/notes/architecture.md" },
      { rpc },
    );
    expect(await deepSlot.findByText("notes/architecture.md")).toBeTruthy();
    const deepRoot = deepSlot.container.querySelector("[data-mobile-pane]") as HTMLElement;
    expect(deepRoot.getAttribute("data-mobile-pane")).toBe("note");
  });

  it("completes 1-click browser Device Flow, loads vault, and disconnects cleanly", async () => {
    vi.useFakeTimers();
    try {
      const app = await loadPluginApp(() => import("../src/app"));
      let configured = false;
      let pollCount = 0;
      let startedCpUrl = "";
      let disconnectCalls = 0;

      const rpc = makeBaseRpc({
        status: () => ({
          configured,
          connected: configured,
          cpUrl: startedCpUrl || "https://cp.tr.entire.vc",
          accountEmail: configured ? "alice@entire.vc" : null,
          defaultShareId: configured ? "share-alpha" : null,
          writeApprovalMode: "ask-on-overwrite",
          sharesCount: configured ? 2 : 0,
          filesCount: configured ? 3 : 0,
          lastSyncAt: configured ? 1_764_000_000_000 : null,
          lastError: null,
        }),
        startDeviceConnect: (input) => {
          startedCpUrl = input?.cpUrl ?? "https://cp.tr.entire.vc";
          return {
            sessionId: "sess-ui-1",
            cpUrl: startedCpUrl,
            userCode: "ABCD-1234",
            verificationUri: `${startedCpUrl}/connect`,
            verificationUriComplete: `${startedCpUrl}/connect?code=ABCD-1234`,
            expiresIn: 600,
            interval: 1,
          };
        },
        pollDeviceConnect: () => {
          pollCount += 1;
          if (pollCount === 1) {
            return { status: "pending", interval: 1 };
          }
          configured = true;
          return { status: "approved", userEmail: "alice@entire.vc", sharesCount: 2 };
        },
        disconnect: () => {
          disconnectCalls += 1;
          configured = false;
          return { disconnected: true, revokedKeys: 2 };
        },
      });

      const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, { rpc });
      await act(async () => {
        await Promise.resolve();
      });

      // Switch preset to RU Control Plane.
      fireEvent.click(slot.getByRole("button", { name: /RU \(cp\.teamrelay\.ru\)/i }));
      expect((slot.getByLabelText("Control Plane URL") as HTMLInputElement).value).toBe(
        "https://cp.teamrelay.ru",
      );

      // Start Device Flow.
      await act(async () => {
        fireEvent.click(slot.getByRole("button", { name: /Connect with browser/i }));
        await Promise.resolve();
      });

      expect(slot.getByTestId("tr-device-user-code").textContent).toBe("ABCD-1234");
      const approveLink = slot.getByRole("link", {
        name: /Open Team Relay to approve/i,
      }) as HTMLAnchorElement;
      expect(approveLink.getAttribute("href")).toBe("https://cp.teamrelay.ru/connect?code=ABCD-1234");
      expect(approveLink.getAttribute("target")).toBe("_blank");
      expect(approveLink.getAttribute("rel")).toBe("noopener noreferrer");

      // First poll -> pending.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(pollCount).toBe(1);
      expect(slot.getByTestId("tr-device-user-code").textContent).toBe("ABCD-1234");

      // Second poll -> approved -> vault loads immediately with Connected status + Disconnect button.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(pollCount).toBe(2);
      expect(slot.getByTestId("tr-connected-status").textContent).toContain(
        "Connected · alice@entire.vc",
      );
      expect(slot.getByText("architecture.md")).toBeTruthy();
      expect(slot.container.textContent).not.toContain("tr_agent_");

      // Disconnect returns to unconfigured Connect screen.
      await act(async () => {
        fireEvent.click(slot.getByRole("button", { name: /^Disconnect$/i }));
        await Promise.resolve();
      });
      expect(disconnectCalls).toBe(1);
      expect(slot.getByText("Connect Team Relay")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles Device Flow cancel, denied/expired states, and collapsible manual Agent Key fallback", async () => {
    vi.useFakeTimers();
    try {
      const app = await loadPluginApp(() => import("../src/app"));
      let configured = false;
      let cancelCalls = 0;
      let manualKeyReceived = "";
      let pollOutcome: "denied" | "expired" = "denied";

      const rpc = makeBaseRpc({
        status: () => ({
          configured,
          connected: configured,
          cpUrl: "https://cp.tr.entire.vc",
          accountEmail: null,
          defaultShareId: configured ? "share-alpha" : null,
          writeApprovalMode: "ask-on-overwrite",
          sharesCount: configured ? 2 : 0,
          filesCount: configured ? 3 : 0,
          lastSyncAt: null,
          lastError: null,
        }),
        startDeviceConnect: () => ({
          sessionId: "sess-cancel-1",
          cpUrl: "https://cp.tr.entire.vc",
          userCode: "DENY-9999",
          verificationUri: "https://cp.tr.entire.vc/connect",
          verificationUriComplete: "https://cp.tr.entire.vc/connect?code=DENY-9999",
          expiresIn: 600,
          interval: 1,
        }),
        pollDeviceConnect: () =>
          pollOutcome === "denied"
            ? { status: "denied", message: "Authorization was denied in browser." }
            : { status: "expired", message: "Device code expired." },
        cancelDeviceConnect: () => {
          cancelCalls += 1;
          return { cancelled: true };
        },
        connectWithKey: (input) => {
          manualKeyReceived = input.agentKey;
          configured = true;
          return {
            configured: true,
            connected: true,
            cpUrl: input.cpUrl ?? "https://cp.tr.entire.vc",
            sharesCount: 2,
          };
        },
      });

      const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, { rpc });
      await act(async () => {
        await Promise.resolve();
      });

      // Cancel flow.
      await act(async () => {
        fireEvent.click(slot.getByRole("button", { name: /Connect with browser/i }));
        await Promise.resolve();
      });
      await act(async () => {
        fireEvent.click(slot.getByRole("button", { name: /^Cancel$/i }));
        await Promise.resolve();
      });
      expect(cancelCalls).toBe(1);

      // Denied flow.
      await act(async () => {
        fireEvent.click(slot.getByRole("button", { name: /Connect with browser/i }));
        await Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(slot.getByRole("alert").textContent).toContain("denied");

      // Expired flow.
      pollOutcome = "expired";
      await act(async () => {
        fireEvent.click(slot.getByRole("button", { name: /Connect with browser/i }));
        await Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(slot.getByRole("alert").textContent).toContain("expired");

      // Collapsible manual Agent Key fallback connects and falls back to host in Connected label.
      fireEvent.click(slot.getByRole("button", { name: /Or connect with Agent Key manually/i }));
      fireEvent.change(slot.getByLabelText("Agent Key"), {
        target: { value: "tr_agent_manual_fallback_key" },
      });
      await act(async () => {
        fireEvent.click(slot.getByRole("button", { name: /^Connect with Agent Key$/i }));
        await Promise.resolve();
      });
      expect(manualKeyReceived).toBe("tr_agent_manual_fallback_key");
      expect(slot.getByTestId("tr-connected-status").textContent).toContain(
        "Connected · cp.tr.entire.vc",
      );
      expect(slot.container.textContent).not.toContain("tr_agent_manual_fallback_key");
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns navPanel to Connect screen after revoked-key server rejection and allows Device Flow reconnect", async () => {
    vi.useFakeTimers();
    try {
      const app = await loadPluginApp(() => import("../src/app"));
      let configured = true;
      let connected = true;
      let lastError: string | null = null;
      let accountEmail: string | null = "qa@entire.vc";

      const rpc = makeBaseRpc({
        status: () => ({
          configured,
          connected,
          cpUrl: "https://cp.tr.entire.vc",
          accountEmail,
          defaultShareId: configured ? "share-alpha" : null,
          writeApprovalMode: "ask-on-overwrite",
          sharesCount: configured ? 1 : 0,
          filesCount: configured ? 2 : 0,
          lastSyncAt: configured ? 1_764_000_000_000 : null,
          lastError,
        }),
        syncNow: () => {
          // Server rejects revoked sole key and clears auth + cache.
          configured = false;
          connected = false;
          accountEmail = null;
          lastError = "Authentication failed (403): Agent key has been revoked";
          return {
            syncedAt: 1_764_000_300_000,
            sharesCount: 0,
            filesCount: 0,
            changed: true,
            errors: {
              "share-alpha": "Authentication failed (403): Agent key has been revoked",
            },
          };
        },
        startDeviceConnect: () => ({
          sessionId: "sess-reconnect-1",
          cpUrl: "https://cp.tr.entire.vc",
          userCode: "RCN1-2345",
          verificationUri: "https://cp.tr.entire.vc/connect",
          verificationUriComplete: "https://cp.tr.entire.vc/connect?code=RCN1-2345",
          expiresIn: 600,
          interval: 1,
        }),
        pollDeviceConnect: () => {
          configured = true;
          connected = true;
          accountEmail = "qa@entire.vc";
          lastError = null;
          return { status: "approved", userEmail: "qa@entire.vc", sharesCount: 1 };
        },
      });

      const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, { rpc });
      await act(async () => {
        await Promise.resolve();
      });

      // Positive control: connected state before revocation.
      expect(slot.getByTestId("tr-connected-status").textContent).toContain(
        "Connected · qa@entire.vc",
      );
      expect(slot.getByText("architecture.md")).toBeTruthy();

      // Trigger Sync after key revocation -> must switch to Connect screen, no Connected/Disconnect/vault actions.
      await act(async () => {
        fireEvent.click(slot.getByRole("button", { name: "Sync vault" }));
        await Promise.resolve();
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(slot.getByText("Connect Team Relay")).toBeTruthy();
      expect(slot.getByRole("button", { name: /Connect with browser/i })).toBeTruthy();
      expect(slot.getByRole("alert").textContent).toContain("Agent key has been revoked");
      expect(slot.queryByTestId("tr-connected-status")).toBeNull();
      expect(slot.queryByRole("button", { name: /^Disconnect$/i })).toBeNull();
      expect(slot.queryByRole("button", { name: "Sync vault" })).toBeNull();
      expect(slot.queryByText("architecture.md")).toBeNull();

      // Reconnect via Device Flow without manual settings cleanup.
      await act(async () => {
        fireEvent.click(slot.getByRole("button", { name: /Connect with browser/i }));
        await Promise.resolve();
      });
      expect(slot.getByTestId("tr-device-user-code").textContent).toBe("RCN1-2345");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(slot.getByTestId("tr-connected-status").textContent).toContain(
        "Connected · qa@entire.vc",
      );
      expect(slot.getByText("architecture.md")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

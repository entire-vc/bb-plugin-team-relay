import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { TeamRelayApprovalCard } from "./ui/approval-card";
import { TR_ICONS } from "./ui/icons";
import { TeamRelayNavPanel } from "./ui/nav-panel";
import { TeamRelayOverlay } from "./ui/overlay";
import {
  openSaveNoteModal,
  openSearchModal,
  requestVaultSync,
} from "./ui/overlay-store";
import { ThreadVaultTab } from "./ui/thread-vault-tab";

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "team-relay",
    title: "Team Relay",
    icon: TR_ICONS.logo,
    path: "team-relay",
    component: TeamRelayNavPanel,
  });

  app.slots.experimental_tab({
    id: "vault",
    title: "Vault",
    icon: TR_ICONS.logo,
    context: { kind: "thread" },
    availability: "fixed",
    layout: "flush",
    component: ThreadVaultTab,
  });

  app.slots.messageAction({
    id: "save-to-team-relay",
    title: "Save to Team Relay",
    icon: TR_ICONS.logo,
    run(context) {
      const selected = context.selectedText?.trim();
      const content = selected && selected.length > 0 ? selected : context.message.text;
      openSaveNoteModal({
        threadId: context.threadId,
        projectId: null,
        content,
        isSelection: Boolean(selected && selected.length > 0),
        sourceRole: context.message.role,
      });
    },
  });

  app.slots.pendingInteraction({
    id: "tr-write-confirm",
    component: TeamRelayApprovalCard,
  });

  app.slots.pendingInteraction({
    id: "tr-delete-confirm",
    component: TeamRelayApprovalCard,
  });

  app.slots.experimental_appOverlay({
    id: "team-relay-overlay",
    component: TeamRelayOverlay,
  });

  app.commands.register({
    id: "search-vault",
    title: "Team Relay: Search vault",
    run(context) {
      openSearchModal({
        threadId: context.threadId,
        projectId: context.projectId,
      });
    },
  });

  app.commands.register({
    id: "save-note",
    title: "Team Relay: Save note",
    run(context) {
      openSaveNoteModal({
        threadId: context.threadId,
        projectId: context.projectId,
        content: "# Note\n\n",
        isSelection: false,
      });
    },
  });

  app.commands.register({
    id: "sync-index",
    title: "Team Relay: Sync index",
    run() {
      requestVaultSync();
    },
  });
});

import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const writeApprovalModeSchema = z.enum([
  "ask-on-overwrite",
  "always-ask",
  "allow",
]);
export type WriteApprovalMode = z.infer<typeof writeApprovalModeSchema>;

export const trShareSchema = z.object({
  shareId: z.string(),
  name: z.string(),
  kind: z.string(),
  slug: z.string().nullable(),
  webUrl: z.string().nullable(),
  visibility: z.string().nullable(),
  scopes: z.array(z.string()),
  fileCount: z.number().int().nullable(),
  syncedAt: z.number().int().nullable(),
});
export type TrShareDto = z.infer<typeof trShareSchema>;

export const trFileSchema = z.object({
  shareId: z.string(),
  path: z.string(),
  size: z.number().int(),
  sha256: z.string().nullable(),
  updatedAt: z.string().nullable(),
  snippet: z.string().nullable(),
});
export type TrFileDto = z.infer<typeof trFileSchema>;

export const trProjectBindingSchema = z.object({
  bbProjectId: z.string(),
  shareId: z.string(),
  shareName: z.string().nullable(),
  defaultFolder: z.string(),
  updatedAt: z.number().int(),
});
export type TrProjectBindingDto = z.infer<typeof trProjectBindingSchema>;

export const linkedNoteSchema = z.object({
  shareId: z.string(),
  path: z.string(),
  title: z.string().nullable(),
  linkedAt: z.string(),
});
export type LinkedNoteDto = z.infer<typeof linkedNoteSchema>;

export const devicePollStatusSchema = z.enum([
  "pending",
  "slow_down",
  "approved",
  "denied",
  "expired",
]);
export type DevicePollStatus = z.infer<typeof devicePollStatusSchema>;

export const rpcContract = defineRpcContract({
  status: {
    input: z.null().optional(),
    output: z.object({
      configured: z.boolean(),
      connected: z.boolean(),
      cpUrl: z.string(),
      accountEmail: z.string().nullable(),
      defaultShareId: z.string().nullable(),
      writeApprovalMode: writeApprovalModeSchema,
      sharesCount: z.number().int(),
      filesCount: z.number().int(),
      lastSyncAt: z.number().int().nullable(),
      lastError: z.string().nullable(),
    }),
  },
  startDeviceConnect: {
    input: z
      .object({
        cpUrl: z.string().optional(),
        clientName: z.string().min(1).max(128).optional(),
        deviceLabel: z.string().min(1).max(255).optional(),
      })
      .nullable()
      .optional(),
    output: z.object({
      sessionId: z.string(),
      cpUrl: z.string(),
      userCode: z.string(),
      verificationUri: z.string(),
      verificationUriComplete: z.string(),
      expiresIn: z.number().int(),
      interval: z.number().int(),
    }),
  },
  pollDeviceConnect: {
    input: z.object({
      sessionId: z.string().min(1),
    }),
    output: z.object({
      status: devicePollStatusSchema,
      interval: z.number().int().optional(),
      userEmail: z.string().nullable().optional(),
      sharesCount: z.number().int().optional(),
      message: z.string().nullable().optional(),
    }),
  },
  cancelDeviceConnect: {
    input: z
      .object({
        sessionId: z.string().min(1).optional(),
      })
      .nullable()
      .optional(),
    output: z.object({
      cancelled: z.boolean(),
    }),
  },
  connectWithKey: {
    input: z.object({
      cpUrl: z.string().optional(),
      agentKey: z.string().trim().min(1),
      shareKeys: z.string().optional(),
      defaultShareId: z.string().optional(),
    }),
    output: z.object({
      configured: z.boolean(),
      connected: z.boolean(),
      cpUrl: z.string(),
      sharesCount: z.number().int(),
    }),
  },
  disconnect: {
    input: z.null().optional(),
    output: z.object({
      disconnected: z.boolean(),
      revokedKeys: z.number().int(),
    }),
  },
  listShares: {
    input: z
      .object({
        refresh: z.boolean().optional(),
      })
      .nullable()
      .optional(),
    output: z.object({
      shares: z.array(trShareSchema),
      errors: z.record(z.string(), z.string()),
      fromCache: z.boolean(),
    }),
  },
  listFiles: {
    input: z
      .object({
        shareId: z.string().min(1).optional(),
        prefix: z.string().optional(),
        refresh: z.boolean().optional(),
      })
      .nullable()
      .optional(),
    output: z.object({
      shareId: z.string(),
      files: z.array(trFileSchema),
      fromCache: z.boolean(),
    }),
  },
  searchFiles: {
    input: z.object({
      query: z.string().trim().min(1),
      shareId: z.string().min(1).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    output: z.object({
      results: z.array(trFileSchema),
    }),
  },
  readFile: {
    input: z.object({
      shareId: z.string().min(1).optional(),
      path: z.string().min(1),
    }),
    output: z.object({
      shareId: z.string(),
      path: z.string(),
      content: z.string(),
      sha256: z.string(),
      size: z.number().int(),
      updatedAt: z.string().nullable(),
      mime: z.string(),
    }),
  },
  upsertFile: {
    input: z.object({
      shareId: z.string().min(1).optional(),
      path: z.string().min(1),
      content: z.string(),
      expectedSha256: z.string().nullable().optional(),
      expectedUpdatedAt: z.string().nullable().optional(),
      ifNotExists: z.boolean().optional(),
      threadId: z.string().min(1).optional(),
    }),
    output: z.object({
      shareId: z.string(),
      path: z.string(),
      sha256: z.string(),
      size: z.number().int(),
      updatedAt: z.string(),
      created: z.boolean(),
    }),
  },
  deleteFile: {
    input: z.object({
      shareId: z.string().min(1).optional(),
      path: z.string().min(1),
      expectedSha256: z.string().min(1).optional(),
    }),
    output: z.object({
      deleted: z.boolean(),
      shareId: z.string(),
      path: z.string(),
      sha256: z.string(),
    }),
  },
  getWebShareUrl: {
    input: z.object({
      shareId: z.string().min(1).optional(),
      path: z.string().optional(),
    }),
    output: z.object({
      shareId: z.string(),
      path: z.string().nullable(),
      webUrl: z.string().nullable(),
      webSlug: z.string().nullable(),
      published: z.boolean(),
    }),
  },
  getProjectBinding: {
    input: z.object({
      projectId: z.string().min(1),
    }),
    output: z.object({
      binding: trProjectBindingSchema.nullable(),
    }),
  },
  setProjectBinding: {
    input: z.object({
      projectId: z.string().min(1),
      shareId: z.string().min(1),
      shareName: z.string().nullable().optional(),
      defaultFolder: z.string().optional(),
    }),
    output: z.object({
      binding: trProjectBindingSchema,
    }),
  },
  syncNow: {
    input: z
      .object({
        shareId: z.string().min(1).optional(),
      })
      .nullable()
      .optional(),
    output: z.object({
      syncedAt: z.number().int(),
      sharesCount: z.number().int(),
      filesCount: z.number().int(),
      changed: z.boolean(),
      errors: z.record(z.string(), z.string()),
    }),
  },
  linkNoteToThread: {
    input: z.object({
      threadId: z.string().min(1),
      shareId: z.string().min(1),
      path: z.string().min(1),
      title: z.string().nullable().optional(),
    }),
    output: z.object({
      threadId: z.string(),
      notes: z.array(linkedNoteSchema),
    }),
  },
  getThreadNotes: {
    input: z.object({
      threadId: z.string().min(1),
    }),
    output: z.object({
      threadId: z.string(),
      notes: z.array(linkedNoteSchema),
    }),
  },
});

export type TeamRelayRpcContract = typeof rpcContract;

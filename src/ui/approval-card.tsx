import { useCallback, useEffect, useState } from "react";
import {
  experimental_Icon as BbIcon,
  experimental_useQuestionFormHost,
  type PluginPendingInteractionProps,
} from "@get-bb/plugin-sdk/app";
import { formatBytes, formatErrorMessage } from "./vault-utils";

interface ApprovalPayload {
  operation: "overwrite" | "create" | "delete";
  shareId: string;
  path: string;
  summary: string | null;
  reason: string | null;
  existingSize: number | null;
  newSize: number | null;
  existingSha256: string | null;
  diffPreview: string | null;
  linesAdded: number | null;
  linesRemoved: number | null;
}

function parseApprovalPayload(raw: unknown): ApprovalPayload {
  const rec =
    raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const rawOp = rec.operation;
  const operation: "overwrite" | "create" | "delete" =
    rawOp === "delete" || rawOp === "create" || rawOp === "overwrite" ? rawOp : "overwrite";

  return {
    operation,
    shareId: typeof rec.shareId === "string" ? rec.shareId : "unknown",
    path: typeof rec.path === "string" ? rec.path : "unknown",
    summary: typeof rec.summary === "string" && rec.summary.trim() ? rec.summary.trim() : null,
    reason: typeof rec.reason === "string" && rec.reason.trim() ? rec.reason.trim() : null,
    existingSize: typeof rec.existingSize === "number" ? rec.existingSize : null,
    newSize: typeof rec.newSize === "number" ? rec.newSize : null,
    existingSha256:
      typeof rec.existingSha256 === "string"
        ? rec.existingSha256
        : typeof rec.expectedSha256 === "string"
          ? rec.expectedSha256
          : null,
    diffPreview:
      typeof rec.diffPreview === "string" && rec.diffPreview.length > 0 ? rec.diffPreview : null,
    linesAdded: typeof rec.linesAdded === "number" ? rec.linesAdded : null,
    linesRemoved: typeof rec.linesRemoved === "number" ? rec.linesRemoved : null,
  };
}

export function TeamRelayApprovalCard({
  interaction,
  submit,
}: PluginPendingInteractionProps) {
  const payload = parseApprovalPayload(interaction.payload);
  const formHost = experimental_useQuestionFormHost();

  const [submitting, setSubmitting] = useState<"approve" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleDecision = useCallback(
    async (approved: boolean) => {
      if (submitting !== null) return;
      setSubmitting(approved ? "approve" : "reject");
      setError(null);
      try {
        await submit({
          approved,
          decision: approved ? "approve" : "reject",
        });
      } catch (err) {
        setError(formatErrorMessage(err));
        setSubmitting(null);
      }
    },
    [submit, submitting],
  );

  useEffect(() => {
    return formHost.registerActionHandler((action) => {
      if (action === "submit") {
        void handleDecision(true);
        return true;
      }
      if (action === "cancel") {
        void handleDecision(false);
        return true;
      }
      return false;
    });
  }, [formHost, handleDecision]);

  const isDelete = payload.operation === "delete";
  const operationLabel =
    payload.operation === "delete"
      ? "Delete note"
      : payload.operation === "create"
        ? "Create note"
        : "Overwrite note";

  const sizeDelta =
    payload.existingSize !== null && payload.newSize !== null
      ? payload.newSize - payload.existingSize
      : null;

  return (
    <div
      data-question-form=""
      className="rounded-lg border border-border bg-card p-4 text-foreground shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BbIcon
            name={isDelete ? "Trash2" : "AlertTriangle"}
            className={isDelete ? "size-4 text-destructive" : "size-4 text-amber-500"}
            aria-hidden
          />
          <h3 className="text-sm font-semibold">{interaction.title || operationLabel}</h3>
        </div>
        <span
          className={
            isDelete
              ? "rounded bg-destructive/15 px-2 py-0.5 text-[11px] font-medium uppercase text-destructive"
              : "rounded bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium uppercase text-amber-600 dark:text-amber-400"
          }
        >
          {payload.operation}
        </span>
      </div>

      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Share</dt>
        <dd className="truncate font-mono text-foreground">{payload.shareId}</dd>
        <dt className="text-muted-foreground">Path</dt>
        <dd className="truncate font-mono text-foreground">{payload.path}</dd>
        {payload.existingSize !== null || payload.newSize !== null ? (
          <>
            <dt className="text-muted-foreground">Size</dt>
            <dd className="font-mono text-foreground">
              {payload.existingSize !== null ? formatBytes(payload.existingSize) : "new"}
              {payload.newSize !== null ? ` → ${formatBytes(payload.newSize)}` : ""}
              {sizeDelta !== null
                ? ` (${sizeDelta >= 0 ? "+" : ""}${sizeDelta} B)`
                : ""}
            </dd>
          </>
        ) : null}
        {payload.linesAdded !== null || payload.linesRemoved !== null ? (
          <>
            <dt className="text-muted-foreground">Lines</dt>
            <dd className="font-mono text-foreground">
              +{payload.linesAdded ?? 0} / -{payload.linesRemoved ?? 0}
            </dd>
          </>
        ) : null}
        {payload.existingSha256 ? (
          <>
            <dt className="text-muted-foreground">If-Match sha256</dt>
            <dd className="font-mono text-muted-foreground">{payload.existingSha256.slice(0, 16)}</dd>
          </>
        ) : null}
        {payload.summary ? (
          <>
            <dt className="text-muted-foreground">Summary</dt>
            <dd className="text-foreground">{payload.summary}</dd>
          </>
        ) : null}
        {payload.reason ? (
          <>
            <dt className="text-muted-foreground">Reason</dt>
            <dd className="text-foreground">{payload.reason}</dd>
          </>
        ) : null}
      </dl>

      {payload.diffPreview ? (
        <div className="mt-3">
          <div className="mb-1 text-[11px] font-medium text-muted-foreground">Diff preview</div>
          <pre className="max-h-48 overflow-auto rounded-md border border-border bg-muted/40 p-2 font-mono text-[11px] leading-relaxed">
            {payload.diffPreview.split("\n").map((line, idx) => (
              <div
                key={idx}
                className={
                  line.startsWith("+ ")
                    ? "text-emerald-600 dark:text-emerald-400"
                    : line.startsWith("- ")
                      ? "text-destructive"
                      : "text-muted-foreground"
                }
              >
                {line}
              </div>
            ))}
          </pre>
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}

      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => void handleDecision(false)}
          disabled={submitting !== null}
          className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
        >
          {submitting === "reject" ? "Rejecting…" : "Reject"}
        </button>
        <button
          type="button"
          onClick={() => void handleDecision(true)}
          disabled={submitting !== null}
          className={
            isDelete
              ? "rounded-md bg-destructive px-3 py-1.5 text-xs font-medium text-destructive-foreground hover:opacity-90 disabled:opacity-50"
              : "rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          }
        >
          {submitting === "approve" ? "Approving…" : "Approve"}
        </button>
      </div>
    </div>
  );
}

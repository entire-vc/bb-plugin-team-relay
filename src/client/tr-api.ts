import { createHash } from "node:crypto";

export const DEFAULT_CP_URL = "https://cp.tr.entire.vc";
export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024; // 1 MiB
export const DEFAULT_META_TIMEOUT_MS = 10_000;
export const DEFAULT_IO_TIMEOUT_MS = 30_000;
const MAX_JSON_RESPONSE_BYTES = 16 * 1024 * 1024; // 16 MiB safety cap for files-index JSON
const MAX_ERROR_BODY_BYTES = 64 * 1024;

export type TrApiErrorCode =
  | "UNCONFIGURED"
  | "INVALID_URL"
  | "INVALID_PATH"
  | "INVALID_SHARE"
  | "AUTH_ERROR"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PRECONDITION_REQUIRED"
  | "FILE_TOO_LARGE"
  | "NOT_SUPPORTED"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "API_ERROR";

export class TrApiError extends Error {
  readonly code: TrApiErrorCode;
  readonly status: number | undefined;
  readonly shareId: string | undefined;
  readonly path: string | undefined;

  constructor(
    code: TrApiErrorCode,
    message: string,
    options?: {
      status?: number;
      shareId?: string;
      path?: string;
    },
  ) {
    super(message);
    this.name = "TrApiError";
    this.code = code;
    this.status = options?.status;
    this.shareId = options?.shareId;
    this.path = options?.path;
  }
}

const KEY_INVALIDATION_DETAIL_RE = /\b(?:revoked|expired|invalid agent key)\b/iu;

/**
 * Returns `true` when an error represents a server-rejected, revoked, expired,
 * or invalid agent key (as opposed to a valid key lacking a write/read scope).
 */
export function isAgentKeyRevokedOrInvalidError(err: unknown): boolean {
  if (!(err instanceof TrApiError) || err.code !== "AUTH_ERROR") {
    return false;
  }
  if (err.status === 401) {
    return true;
  }
  if (err.status === 403) {
    return KEY_INVALIDATION_DETAIL_RE.test(err.message);
  }
  return false;
}

/**
 * Matches formatted `TrApiClient` auth error strings (e.g. from `listShares().errors`)
 * indicating that the configured agent key itself is revoked, expired, or invalid.
 */
export function isAgentKeyRevokedOrInvalidMessage(message: string): boolean {
  if (/Authentication failed \(401\)/iu.test(message)) {
    return true;
  }
  return (
    /Authentication failed \(403\)/iu.test(message) &&
    KEY_INVALIDATION_DETAIL_RE.test(message)
  );
}

export interface TrApiClientConfig {
  cpUrl?: string;
  agentKey?: string;
  shareKeys?: string | Record<string, string>;
  defaultShareId?: string;
  maxFileBytes?: number;
  metaTimeoutMs?: number;
  ioTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface TrAgentKeyShareSummary {
  id: string;
  kind: string;
  path: string;
  web_slug: string | null;
  web_published: boolean;
  web_url?: string | null;
}

export interface TrServerInfo {
  syncDelete: boolean;
  webPublishEnabled: boolean;
  webPublishBaseUrl: string | null;
}

export interface TrAgentKeyInfo {
  id: string;
  label: string | null;
  share_id: string;
  scopes: string[];
  expires_at: string | null;
  last_used_at: string | null;
  share?: TrAgentKeyShareSummary;
}

export interface TrShareSummary {
  shareId: string;
  name: string;
  kind: string;
  slug: string | null;
  webUrl: string | null;
  visibility: string | null;
  scopes: string[];
  fileCount: number | null;
  raw?: Record<string, unknown>;
}

export interface TrListSharesResult {
  shares: TrShareSummary[];
  errors: Record<string, string>;
}

export interface TrFileIndexItem {
  path: string;
  sha256: string;
  size: number;
  updatedAt: string;
  type: string;
  origin: string;
}

export interface TrReadFileResult {
  shareId: string;
  path: string;
  content: string;
  sha256: string;
  size: number;
  updatedAt: string | null;
  mime: string;
}

export interface TrUpsertOptions {
  expectedSha256?: string | null;
  ifNotExists?: boolean;
  contentType?: string;
}

export interface TrUpsertFileResult {
  shareId: string;
  path: string;
  sha256: string;
  size: number;
  updatedAt: string;
  created: boolean;
}

export interface TrDeleteOptions {
  expectedSha256?: string;
}

export interface TrDeleteFileResult {
  deleted: true;
  shareId: string;
  path: string;
  sha256: string;
}

export interface TrWebShareUrlResult {
  shareId: string;
  path: string | null;
  webUrl: string | null;
  webSlug: string | null;
  published: boolean;
}

export interface TrDeviceStartResult {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
}

export interface TrDeviceApprovedShare {
  id: string;
  name: string;
  path: string | null;
  kind: string;
  scopes: string[];
  webSlug: string | null;
  webPublished: boolean;
}

export type TrDevicePollResult =
  | { status: "authorization_pending"; interval: number }
  | { status: "slow_down"; interval: number }
  | { status: "access_denied" }
  | { status: "expired_token"; detail: string }
  | {
      status: "approved";
      agentKey: string;
      shareKeys: Record<string, string>;
      userEmail: string | null;
      shares: TrDeviceApprovedShare[];
    };

export interface TrRevokeKeysResult {
  attempted: number;
  revoked: number;
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u;
const SHARE_REF_RE = /^[A-Za-z0-9._-]+$/u;
const AGENT_KEY_TOKEN_RE = /tr_agent_[A-Za-z0-9_-]+/gu;
const MAX_PATH_LENGTH = 1024;
const MAX_SHARE_REF_LENGTH = 256;

/**
 * Parse RELAY_AGENT_KEYS-style `shareRef:key` pairs separated by commas or newlines.
 * Splits on the first `:` so keys containing colons remain intact.
 */
export function parseShareKeys(raw?: string | Record<string, string>): Record<string, string> {
  if (!raw) return {};
  if (typeof raw !== "string") {
    const out: Record<string, string> = {};
    for (const [ref, key] of Object.entries(raw)) {
      const cleanRef = ref.trim();
      const cleanKey = key.trim();
      if (cleanRef && cleanKey) {
        out[cleanRef] = cleanKey;
      }
    }
    return out;
  }
  const out: Record<string, string> = {};
  for (const part of raw.split(/[,\n]/u)) {
    const entry = part.trim();
    if (!entry) continue;
    const colonIndex = entry.indexOf(":");
    if (colonIndex <= 0) continue;
    const ref = entry.slice(0, colonIndex).trim();
    const key = entry.slice(colonIndex + 1).trim();
    if (ref && key) {
      out[ref] = key;
    }
  }
  return out;
}

/**
 * Serialize a `shareId -> agentKey` map into `RELAY_AGENT_KEYS` (`shareRef:key,...`) format.
 */
export function formatShareKeys(shareKeys: Record<string, string>): string {
  const entries: string[] = [];
  for (const [rawRef, rawKey] of Object.entries(shareKeys)) {
    const ref = rawRef.trim();
    const key = rawKey.trim();
    if (ref && key) {
      entries.push(`${ref}:${key}`);
    }
  }
  return entries.join(",");
}

/**
 * Scrub configured agent keys and any `tr_agent_*` token from logs and error text.
 */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length >= 4) {
      result = result.split(secret).join("[REDACTED]");
    }
  }
  return result.replace(AGENT_KEY_TOKEN_RE, "[REDACTED]");
}

/**
 * Validate and normalize a share UUID or web slug before placing it in a URL path.
 */
export function validateShareRef(rawRef: string): string {
  const trimmed = rawRef.trim();
  if (!trimmed || trimmed.length > MAX_SHARE_REF_LENGTH) {
    throw new TrApiError("INVALID_SHARE", "Invalid share identifier: must be non-empty.");
  }
  if (
    CONTROL_CHAR_RE.test(trimmed) ||
    !SHARE_REF_RE.test(trimmed) ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("..")
  ) {
    throw new TrApiError(
      "INVALID_SHARE",
      "Invalid share identifier: contains disallowed characters.",
    );
  }
  return trimmed;
}

/**
 * Validate a relative vault file path. Rejects leading `/`, NUL/control bytes,
 * backslashes, empty segments, and `.` / `..` traversal segments.
 */
export function normalizeRelativePath(rawPath: string): string {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    throw new TrApiError("INVALID_PATH", "File path must be a non-empty string.");
  }
  if (rawPath.length > MAX_PATH_LENGTH) {
    throw new TrApiError("INVALID_PATH", `File path exceeds maximum length (${MAX_PATH_LENGTH}).`);
  }
  if (CONTROL_CHAR_RE.test(rawPath)) {
    throw new TrApiError("INVALID_PATH", "File path must not contain NUL or control characters.");
  }
  if (rawPath.includes("\\")) {
    throw new TrApiError("INVALID_PATH", "File path must use forward slashes ('/').");
  }
  if (rawPath.startsWith("/")) {
    throw new TrApiError("INVALID_PATH", "File path must be relative (leading '/' is not allowed).");
  }
  if (rawPath.endsWith("/")) {
    throw new TrApiError("INVALID_PATH", "File path must refer to a file, not a trailing directory slash.");
  }
  const segments = rawPath.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new TrApiError(
        "INVALID_PATH",
        "File path contains invalid or path-traversal segments ('.', '..', or empty segment).",
      );
    }
  }
  return segments.join("/");
}

/**
 * Validate an optional directory prefix used for filtering file listings.
 */
export function normalizePrefix(rawPrefix?: string): string {
  if (rawPrefix === undefined || rawPrefix === "") return "";
  if (CONTROL_CHAR_RE.test(rawPrefix)) {
    throw new TrApiError("INVALID_PATH", "Prefix must not contain NUL or control characters.");
  }
  if (rawPrefix.includes("\\")) {
    throw new TrApiError("INVALID_PATH", "Prefix must use forward slashes ('/').");
  }
  if (rawPrefix.startsWith("/")) {
    throw new TrApiError("INVALID_PATH", "Prefix must be relative (leading '/' is not allowed).");
  }
  const trimmed = rawPrefix.replace(/\/+$/u, "");
  if (trimmed === "") return "";
  const segments = trimmed.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new TrApiError(
        "INVALID_PATH",
        "Prefix contains invalid or path-traversal segments.",
      );
    }
  }
  return segments.join("/");
}

export function validateCpUrl(rawUrl?: string): string {
  const candidate = (rawUrl?.trim() || DEFAULT_CP_URL).replace(/\/+$/u, "");
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new TrApiError("INVALID_URL", "Control Plane URL is not a valid URL.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new TrApiError("INVALID_URL", "Control Plane URL must use http or https.");
  }
  if (parsed.username || parsed.password) {
    throw new TrApiError("INVALID_URL", "Control Plane URL must not embed credentials.");
  }
  return candidate;
}

/**
 * Normalize a Control Plane `features.web_publish_domain` value (bare host,
 * host:port, or explicit http(s) URL) into a canonical base URL without
 * trailing slash. Returns `null` when empty or unsafe.
 */
export function normalizeWebPublishBaseUrl(rawDomain: unknown): string | null {
  if (typeof rawDomain !== "string") return null;
  const trimmed = rawDomain.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed) || /\s/u.test(trimmed) || trimmed.includes("\\")) {
    return null;
  }

  let candidate: string;
  if (/^https?:\/\//iu.test(trimmed)) {
    candidate = trimmed;
  } else {
    if (
      trimmed.includes("://") ||
      trimmed.startsWith("/") ||
      trimmed.includes("@") ||
      trimmed.includes("?") ||
      trimmed.includes("#")
    ) {
      return null;
    }
    const colonIdx = trimmed.indexOf(":");
    const slashIdx = trimmed.indexOf("/");
    if (colonIdx !== -1 && (slashIdx === -1 || colonIdx < slashIdx)) {
      const afterColon =
        slashIdx === -1 ? trimmed.slice(colonIdx + 1) : trimmed.slice(colonIdx + 1, slashIdx);
      if (!/^\d{1,5}$/u.test(afterColon)) {
        return null;
      }
    }
    candidate = `https://${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || !parsed.hostname) {
    return null;
  }
  const cleanPath = parsed.pathname.replace(/\/+$/u, "");
  return `${parsed.origin}${cleanPath}`;
}

function normalizeExplicitShareWebUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//iu.test(trimmed)) {
    return null;
  }
  return normalizeWebPublishBaseUrl(trimmed);
}

export function parseEtag(etagHeader: string | null): string | null {
  if (!etagHeader) return null;
  let value = etagHeader.trim();
  if (value.startsWith("W/")) {
    value = value.slice(2).trim();
  }
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    value = value.slice(1, -1);
  }
  const normalized = value.trim().toLowerCase();
  if (normalized.length === 0) return null;
  const shaWithEncodingSuffix = /^([0-9a-f]{64})-(?:gzip|br|deflate|zstd)$/u.exec(normalized);
  if (shaWithEncodingSuffix?.[1]) {
    return shaWithEncodingSuffix[1];
  }
  return normalized;
}

function encodePathSegments(relativePath: string): string {
  return relativePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function extractDetail(bodyText: string, status: number): string {
  const trimmed = bodyText.trim();
  if (!trimmed) return `HTTP ${status}`;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof parsed.detail === "string" && parsed.detail.trim()) {
      return parsed.detail.trim();
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message.trim();
    }
  } catch {
    // Plain text error body.
  }
  return trimmed.slice(0, 300);
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    const err = new Error("aborted");
    err.name = "AbortError";
    return Promise.reject(err);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      const err = new Error("aborted");
      err.name = "AbortError";
      reject(err);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Stream-read a Response body while enforcing both the active AbortSignal (timeout)
 * and a hard byte ceiling (cancelling immediately if exceeded, even without Content-Length).
 */
async function readBodyBytesWithLimit(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
  context: { shareId?: string; path?: string; truncate?: boolean },
): Promise<Uint8Array> {
  const declaredLength = response.headers.get("content-length");
  if (!context.truncate && declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      response.body?.cancel().catch(() => {});
      throw new TrApiError(
        "FILE_TOO_LARGE",
        `Response (${parsedLength} bytes) exceeds maximum allowed size (${maxBytes} bytes).`,
        { shareId: context.shareId, path: context.path },
      );
    }
  }

  if (response.body) {
    const reader = response.body.getReader();
    const onAbort = () => {
      reader.cancel().catch(() => {});
    };
    signal.addEventListener("abort", onAbort, { once: true });

    const chunks: Uint8Array[] = [];
    let total = 0;

    try {
      while (true) {
        const { done, value } = await raceWithAbort(reader.read(), signal);
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        if (total + value.byteLength > maxBytes) {
          if (context.truncate) {
            const remaining = maxBytes - total;
            if (remaining > 0) {
              chunks.push(value.subarray(0, remaining));
              total += remaining;
            }
            reader.cancel().catch(() => {});
            break;
          }
          reader.cancel().catch(() => {});
          throw new TrApiError(
            "FILE_TOO_LARGE",
            `File '${context.path ?? "response"}' exceeds maximum allowed size (${maxBytes} bytes).`,
            { shareId: context.shareId, path: context.path },
          );
        }

        chunks.push(value);
        total += value.byteLength;
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      try {
        reader.releaseLock();
      } catch {
        // Ignore if reader is already cancelled/closed.
      }
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }

  const arrayBuffer = await raceWithAbort(response.arrayBuffer(), signal);
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.byteLength > maxBytes) {
    if (context.truncate) {
      return bytes.subarray(0, maxBytes);
    }
    throw new TrApiError(
      "FILE_TOO_LARGE",
      `File '${context.path ?? "response"}' (${bytes.byteLength} bytes) exceeds maximum allowed size (${maxBytes} bytes).`,
      { shareId: context.shareId, path: context.path },
    );
  }
  return bytes;
}

export class TrApiClient {
  readonly cpUrl: string;
  readonly defaultShareId: string | null;
  readonly maxFileBytes: number;
  readonly metaTimeoutMs: number;
  readonly ioTimeoutMs: number;

  private readonly agentKey: string | null;
  private readonly shareKeys: Record<string, string>;
  private readonly shareKeyAliases = new Map<string, string>();
  private readonly fetchImpl: typeof fetch;
  private readonly allSecrets: string[];
  private serverInfoCache: TrServerInfo | null = null;
  private serverInfoInFlight: Promise<TrServerInfo | null> | null = null;
  private syncDeleteForcedUnsupported = false;

  constructor(config: TrApiClientConfig = {}) {
    this.cpUrl = validateCpUrl(config.cpUrl);
    this.agentKey = config.agentKey?.trim() || null;
    this.shareKeys = parseShareKeys(config.shareKeys);
    this.defaultShareId = config.defaultShareId?.trim()
      ? validateShareRef(config.defaultShareId)
      : null;
    this.maxFileBytes = config.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.metaTimeoutMs = config.metaTimeoutMs ?? DEFAULT_META_TIMEOUT_MS;
    this.ioTimeoutMs = config.ioTimeoutMs ?? DEFAULT_IO_TIMEOUT_MS;
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch;

    const secretSet = new Set<string>();
    if (this.agentKey) secretSet.add(this.agentKey);
    for (const key of Object.values(this.shareKeys)) {
      secretSet.add(key);
    }
    this.allSecrets = [...secretSet];
  }

  redact(text: string, extraSecrets: readonly string[] = []): string {
    if (extraSecrets.length === 0) {
      return redactSecrets(text, this.allSecrets);
    }
    return redactSecrets(text, [...this.allSecrets, ...extraSecrets]);
  }

  isConfigured(): boolean {
    return this.agentKey !== null || Object.keys(this.shareKeys).length > 0;
  }

  getConfiguredShareRefs(): string[] {
    const refs = new Set<string>(Object.keys(this.shareKeys));
    if (this.defaultShareId) {
      refs.add(this.defaultShareId);
    }
    return [...refs];
  }

  /**
   * Associate a canonical share UUID and a slug (or alias ref) so per-share keys
   * configured under either identifier resolve cleanly for subsequent calls.
   */
  registerShareAlias(shareId: string, aliasRef: string | null | undefined): void {
    if (!shareId || !aliasRef || shareId === aliasRef) return;
    const keyFromAlias = this.shareKeys[aliasRef] ?? this.shareKeyAliases.get(aliasRef);
    const keyFromId = this.shareKeys[shareId] ?? this.shareKeyAliases.get(shareId);
    if (keyFromAlias && !this.shareKeys[shareId]) {
      this.shareKeyAliases.set(shareId, keyFromAlias);
    }
    if (keyFromId && !this.shareKeys[aliasRef]) {
      this.shareKeyAliases.set(aliasRef, keyFromId);
    }
  }

  private rememberKeyForRef(ref: string, key: string): void {
    if (!ref || !key) return;
    if (!this.shareKeys[ref]) {
      this.shareKeyAliases.set(ref, key);
    }
  }

  getKeyForShare(shareRef?: string): string | null {
    if (shareRef) {
      const direct = this.shareKeys[shareRef];
      if (direct) return direct;
      const aliased = this.shareKeyAliases.get(shareRef);
      if (aliased) return aliased;
    }
    return this.agentKey;
  }

  private requireKey(shareRef?: string): string {
    const key = this.getKeyForShare(shareRef);
    if (!key) {
      throw new TrApiError(
        "UNCONFIGURED",
        "Team Relay agent key is not configured. Set agentKey or shareKeys in plugin settings.",
        { shareId: shareRef },
      );
    }
    return key;
  }

  /**
   * Execute an HTTP request and consume its response body under a single end-to-end
   * timeout timer so hung body streams abort reliably.
   */
  private async withRequestTimeout<T>(
    url: string,
    init: RequestInit & { timeoutMs: number; shareId?: string; path?: string },
    consume: (response: Response, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const { timeoutMs, shareId, path, ...fetchInit } = init;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const parentSignal = fetchInit.signal;
    const onParentAbort = () => controller.abort();
    if (parentSignal) {
      if (parentSignal.aborted) {
        controller.abort();
      } else {
        parentSignal.addEventListener("abort", onParentAbort, { once: true });
      }
    }

    try {
      const response = await raceWithAbort(
        this.fetchImpl(url, {
          ...fetchInit,
          signal: controller.signal,
        }),
        controller.signal,
      );
      return await consume(response, controller.signal);
    } catch (cause) {
      if (cause instanceof TrApiError) {
        throw cause;
      }
      const isAbort =
        controller.signal.aborted ||
        (cause instanceof Error && cause.name === "AbortError");
      if (isAbort) {
        throw new TrApiError(
          "TIMEOUT",
          `Team Relay Control Plane request timed out after ${timeoutMs}ms.`,
          { shareId, path },
        );
      }
      const rawMessage = cause instanceof Error ? cause.message : String(cause);
      throw new TrApiError(
        "NETWORK_ERROR",
        `Team Relay Control Plane request failed: ${this.redact(rawMessage)}`,
        { shareId, path },
      );
    } finally {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener("abort", onParentAbort);
      }
    }
  }

  private async readJsonBody<T>(
    response: Response,
    signal: AbortSignal,
    context: { shareId?: string; path?: string },
  ): Promise<T> {
    const bytes = await readBodyBytesWithLimit(response, MAX_JSON_RESPONSE_BYTES, signal, context);
    const text = new TextDecoder("utf-8").decode(bytes);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new TrApiError("API_ERROR", "Control Plane returned invalid JSON.", context);
    }
  }

  private async mapHttpError(
    response: Response,
    signal: AbortSignal,
    context: { shareId?: string; path?: string },
  ): Promise<TrApiError> {
    let bodyText = "";
    try {
      const bytes = await readBodyBytesWithLimit(response, MAX_ERROR_BODY_BYTES, signal, {
        ...context,
        truncate: true,
      });
      bodyText = new TextDecoder("utf-8").decode(bytes);
    } catch {
      bodyText = "";
    }
    const detail = this.redact(extractDetail(bodyText, response.status));
    if (response.status === 401 || response.status === 403) {
      return new TrApiError("AUTH_ERROR", `Authentication failed (${response.status}): ${detail}`, {
        status: response.status,
        ...context,
      });
    }
    if (response.status === 404) {
      return new TrApiError("NOT_FOUND", `Not found (${response.status}): ${detail}`, {
        status: response.status,
        ...context,
      });
    }
    if (response.status === 405) {
      return new TrApiError(
        "NOT_SUPPORTED",
        `Operation not supported by Control Plane (${response.status}): ${detail}`,
        {
          status: response.status,
          ...context,
        },
      );
    }
    if (response.status === 409 || response.status === 412) {
      return new TrApiError(
        "CONFLICT",
        `Write conflict (${response.status}): ${detail}`,
        {
          status: response.status,
          ...context,
        },
      );
    }
    if (response.status === 413) {
      return new TrApiError("FILE_TOO_LARGE", `File too large (${response.status}): ${detail}`, {
        status: response.status,
        ...context,
      });
    }
    if (response.status === 428) {
      return new TrApiError(
        "PRECONDITION_REQUIRED",
        `Precondition required (${response.status}): ${detail}`,
        {
          status: response.status,
          ...context,
        },
      );
    }
    return new TrApiError("API_ERROR", `Control Plane error (${response.status}): ${detail}`, {
      status: response.status,
      ...context,
    });
  }

  /**
   * Fetch and cache Control Plane metadata from `GET /v1/server/info` (public endpoint).
   * Exposes authoritative `features.web_publish_enabled`, `features.web_publish_domain`,
   * and `features.sync_delete` without guessing domains from `cpUrl`.
   * Transient errors and non-2xx responses are not cached so subsequent calls can retry.
   */
  async getServerInfo(): Promise<TrServerInfo | null> {
    if (this.serverInfoCache !== null) {
      return this.serverInfoCache;
    }
    if (this.serverInfoInFlight !== null) {
      return await this.serverInfoInFlight;
    }
    const task = (async (): Promise<TrServerInfo | null> => {
      try {
        const info = await this.withRequestTimeout(
          `${this.cpUrl}/v1/server/info`,
          {
            method: "GET",
            headers: { Accept: "application/json" },
            timeoutMs: this.metaTimeoutMs,
          },
          async (response, signal) => {
            if (!response.ok) {
              response.body?.cancel().catch(() => {});
              return null;
            }
            const data = await this.readJsonBody<Record<string, unknown>>(response, signal, {});
            const features =
              data && typeof data.features === "object" && data.features !== null
                ? (data.features as Record<string, unknown>)
                : undefined;
            const syncDelete =
              features && typeof features.sync_delete === "boolean"
                ? features.sync_delete
                : true;
            const rawEnabled =
              features && typeof features.web_publish_enabled === "boolean"
                ? features.web_publish_enabled
                : null;
            const webPublishBaseUrl =
              rawEnabled === false
                ? null
                : normalizeWebPublishBaseUrl(features?.web_publish_domain);
            const webPublishEnabled =
              rawEnabled === false ? false : webPublishBaseUrl !== null;
            return {
              syncDelete,
              webPublishEnabled,
              webPublishBaseUrl,
            } satisfies TrServerInfo;
          },
        );
        if (info !== null) {
          this.serverInfoCache = info;
        }
        return info;
      } catch {
        // Do not cache transient network failures.
        return null;
      } finally {
        this.serverInfoInFlight = null;
      }
    })();
    this.serverInfoInFlight = task;
    return await task;
  }

  /**
   * Check `/v1/server/info` once to detect whether `features.sync_delete` is disabled
   * on an older Control Plane. Returns `false` only when the server explicitly reports
   * `sync_delete: false` or returned HTTP 405; otherwise returns `true`.
   */
  private async checkSyncDeleteSupported(): Promise<boolean> {
    if (this.syncDeleteForcedUnsupported) {
      return false;
    }
    const info = await this.getServerInfo();
    return info ? info.syncDelete : true;
  }

  private async resolveWebUrl(
    slug: string | null,
    explicitWebUrl: unknown,
    cleanPath: string | null,
  ): Promise<{ webUrl: string | null; webPublishDisabled: boolean }> {
    const directBase = normalizeExplicitShareWebUrl(explicitWebUrl);
    if (directBase) {
      return {
        webUrl: cleanPath ? `${directBase}/${encodePathSegments(cleanPath)}` : directBase,
        webPublishDisabled: false,
      };
    }
    if (!slug) {
      return { webUrl: null, webPublishDisabled: false };
    }
    const serverInfo = await this.getServerInfo();
    if (!serverInfo) {
      return { webUrl: null, webPublishDisabled: false };
    }
    if (!serverInfo.webPublishEnabled || !serverInfo.webPublishBaseUrl) {
      return { webUrl: null, webPublishDisabled: !serverInfo.webPublishEnabled };
    }
    const shareRoot = `${serverInfo.webPublishBaseUrl}/${encodeURIComponent(slug)}`;
    return {
      webUrl: cleanPath ? `${shareRoot}/${encodePathSegments(cleanPath)}` : shareRoot,
      webPublishDisabled: false,
    };
  }

  private async fetchWhoAmIWithKey(key: string, shareId?: string): Promise<TrAgentKeyInfo> {
    const info = await this.withRequestTimeout(
      `${this.cpUrl}/v1/web/agent-key`,
      {
        method: "GET",
        headers: {
          "X-Agent-Key": key,
          Accept: "application/json",
        },
        timeoutMs: this.metaTimeoutMs,
        shareId,
      },
      async (response, signal) => {
        if (!response.ok) {
          throw await this.mapHttpError(response, signal, { shareId });
        }
        return await this.readJsonBody<TrAgentKeyInfo>(response, signal, { shareId });
      },
    );

    if (info.share_id) {
      this.rememberKeyForRef(info.share_id, key);
    }
    if (info.share?.id) {
      this.rememberKeyForRef(info.share.id, key);
    }
    if (info.share?.web_slug) {
      this.rememberKeyForRef(info.share.web_slug, key);
    }
    return info;
  }

  /**
   * Non-mutating key self-check (does not bump `last_used_at` on the server).
   */
  async selfCheck(shareRef?: string): Promise<TrAgentKeyInfo> {
    const cleanRef = shareRef ? validateShareRef(shareRef) : undefined;
    const key = this.requireKey(cleanRef);
    const endpoint = cleanRef
      ? `${this.cpUrl}/v1/web/shares/${encodeURIComponent(cleanRef)}/agent-key`
      : `${this.cpUrl}/v1/web/agent-key`;

    const info = await this.withRequestTimeout(
      endpoint,
      {
        method: "GET",
        headers: {
          "X-Agent-Key": key,
          Accept: "application/json",
        },
        timeoutMs: this.metaTimeoutMs,
        shareId: cleanRef,
      },
      async (response, signal) => {
        if (!response.ok) {
          throw await this.mapHttpError(response, signal, { shareId: cleanRef });
        }
        return await this.readJsonBody<TrAgentKeyInfo>(response, signal, { shareId: cleanRef });
      },
    );

    if (info.share_id) {
      this.rememberKeyForRef(info.share_id, key);
    }
    if (info.share?.id) {
      this.rememberKeyForRef(info.share.id, key);
    }
    if (info.share?.web_slug) {
      this.rememberKeyForRef(info.share.web_slug, key);
    }
    return info;
  }

  /**
   * List accessible shares configured via `defaultShareId` + `agentKey` and/or
   * multi-share `shareKeys` (`shareRef:key`), or auto-discovered via `GET /v1/web/agent-key`.
   */
  async listShares(): Promise<TrListSharesResult> {
    if (!this.isConfigured()) {
      throw new TrApiError(
        "UNCONFIGURED",
        "Team Relay agent key is not configured. Set agentKey or shareKeys in plugin settings.",
      );
    }

    const refs = this.getConfiguredShareRefs();
    const sharesById = new Map<string, TrShareSummary>();
    const errors: Record<string, string> = {};

    if (refs.length === 0 && this.agentKey) {
      try {
        const whoami = await this.selfCheck();
        const share = whoami.share;
        const shareId = share?.id ?? whoami.share_id;
        const slug = share?.web_slug?.trim() || null;
        const resolved = share?.web_published
          ? await this.resolveWebUrl(slug, share.web_url, null)
          : { webUrl: null, webPublishDisabled: false };
        sharesById.set(shareId, {
          shareId,
          name: share?.path || whoami.label || shareId,
          kind: share?.kind ?? "folder",
          slug,
          webUrl: resolved.webUrl,
          visibility: share?.web_published ? "public" : "private",
          scopes: whoami.scopes ?? [],
          fileCount: null,
          raw: whoami as unknown as Record<string, unknown>,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors["default"] = this.redact(msg);
      }
      return { shares: [...sharesById.values()], errors };
    }

    for (const rawRef of refs) {
      let ref: string;
      try {
        ref = validateShareRef(rawRef);
      } catch (err) {
        errors[rawRef] = this.redact(err instanceof Error ? err.message : String(err));
        continue;
      }

      const key = this.getKeyForShare(ref);
      if (!key) {
        errors[ref] = "No agent key configured for this share.";
        continue;
      }

      let canonicalId = ref;
      let keyLabel: string | null = null;
      let scopes: string[] = [];

      // 1. Self-check key metadata (non-mutating; resolves slug or UUID to canonical share_id).
      try {
        const selfOutcome = await this.withRequestTimeout(
          `${this.cpUrl}/v1/web/shares/${encodeURIComponent(ref)}/agent-key`,
          {
            method: "GET",
            headers: { "X-Agent-Key": key, Accept: "application/json" },
            timeoutMs: this.metaTimeoutMs,
            shareId: ref,
          },
          async (response, signal) => {
            if (response.ok) {
              return {
                ok: true as const,
                info: await this.readJsonBody<TrAgentKeyInfo>(response, signal, { shareId: ref }),
              };
            }
            if (response.status === 401 || response.status === 403) {
              return {
                ok: false as const,
                error: await this.mapHttpError(response, signal, { shareId: ref }),
              };
            }
            response.body?.cancel().catch(() => {});
            return { ok: true as const, info: null };
          },
        );

        if (!selfOutcome.ok) {
          errors[ref] = selfOutcome.error.message;
          continue;
        }
        if (selfOutcome.info) {
          if (selfOutcome.info.share_id) {
            canonicalId = selfOutcome.info.share_id;
            this.rememberKeyForRef(canonicalId, key);
          }
          keyLabel = selfOutcome.info.label ?? null;
          scopes = Array.isArray(selfOutcome.info.scopes) ? selfOutcome.info.scopes : [];
        }
      } catch (err) {
        errors[ref] = this.redact(err instanceof Error ? err.message : String(err));
        continue;
      }

      // 2. Try web share metadata endpoint (succeeds for slug-addressed published shares).
      try {
        const webOutcome = await this.withRequestTimeout(
          `${this.cpUrl}/v1/web/shares/${encodeURIComponent(ref)}`,
          {
            method: "GET",
            headers: { "X-Agent-Key": key, Accept: "application/json" },
            timeoutMs: this.metaTimeoutMs,
            shareId: ref,
          },
          async (response, signal) => {
            if (response.ok) {
              return {
                kind: "ok" as const,
                data: await this.readJsonBody<Record<string, unknown>>(response, signal, {
                  shareId: ref,
                }),
              };
            }
            if (response.status === 404) {
              response.body?.cancel().catch(() => {});
              return { kind: "not_found" as const };
            }
            return {
              kind: "error" as const,
              error: await this.mapHttpError(response, signal, { shareId: ref }),
            };
          },
        );

        if (webOutcome.kind === "ok") {
          const data = webOutcome.data;
          const id = typeof data.id === "string" ? data.id : canonicalId;
          const slug =
            typeof data.web_slug === "string" && data.web_slug.trim()
              ? data.web_slug.trim()
              : null;
          const pathName = typeof data.path === "string" && data.path ? data.path : null;
          const kind = typeof data.kind === "string" ? data.kind : "folder";
          const visibility = typeof data.visibility === "string" ? data.visibility : null;
          const isPublished = data.web_published !== false;
          const resolved = isPublished
            ? await this.resolveWebUrl(slug, data.web_url, null)
            : { webUrl: null, webPublishDisabled: false };

          this.rememberKeyForRef(id, key);
          if (slug) this.rememberKeyForRef(slug, key);

          sharesById.set(id, {
            shareId: id,
            name: pathName ?? keyLabel ?? ref,
            kind,
            slug,
            webUrl: resolved.webUrl,
            visibility,
            scopes,
            fileCount: Array.isArray(data.web_folder_items) ? data.web_folder_items.length : null,
            raw: data,
          });
          continue;
        }

        if (webOutcome.kind === "error") {
          errors[ref] = webOutcome.error.message;
          continue;
        }
      } catch (err) {
        errors[ref] = this.redact(err instanceof Error ? err.message : String(err));
        continue;
      }

      // 3. Fallback for private UUID shares: verify reachability via files-index.
      try {
        const count = await this.withRequestTimeout(
          `${this.cpUrl}/v1/shares/${encodeURIComponent(canonicalId)}/files-index`,
          {
            method: "GET",
            headers: { "X-Agent-Key": key, Accept: "application/json" },
            timeoutMs: this.metaTimeoutMs,
            shareId: canonicalId,
          },
          async (response, signal) => {
            if (!response.ok) {
              throw await this.mapHttpError(response, signal, { shareId: canonicalId });
            }
            const items = await this.readJsonBody<unknown>(response, signal, {
              shareId: canonicalId,
            });
            return Array.isArray(items) ? items.length : 0;
          },
        );

        this.rememberKeyForRef(canonicalId, key);

        let slug: string | null = null;
        let webUrl: string | null = null;
        let shareName = keyLabel ?? ref;
        let kind = "folder";
        let visibility = "private";

        // Best-effort enrichment for UUID-addressed shares that may still be web-published.
        try {
          const whoami = await this.fetchWhoAmIWithKey(key, canonicalId);
          const share = whoami.share;
          if (share && share.id === canonicalId) {
            if (share.path) shareName = share.path;
            if (share.kind) kind = share.kind;
            const discoveredSlug = share.web_slug?.trim() || null;
            if (share.web_published && discoveredSlug) {
              slug = discoveredSlug;
              visibility = "public";
              this.rememberKeyForRef(slug, key);
              const resolved = await this.resolveWebUrl(slug, share.web_url, null);
              webUrl = resolved.webUrl;
            }
          }
        } catch {
          // Older servers or private-only fixtures without /v1/web/agent-key keep private defaults.
        }

        sharesById.set(canonicalId, {
          shareId: canonicalId,
          name: shareName,
          kind,
          slug,
          webUrl,
          visibility,
          scopes,
          fileCount: count,
        });
      } catch (err) {
        errors[ref] = this.redact(err instanceof Error ? err.message : String(err));
      }
    }

    return { shares: [...sharesById.values()], errors };
  }

  /**
   * Fetch the sync-artifact file index for a folder share.
   */
  async listFiles(shareId: string, prefix?: string): Promise<TrFileIndexItem[]> {
    const cleanShare = validateShareRef(shareId);
    const cleanPrefix = normalizePrefix(prefix);
    const key = this.requireKey(cleanShare);

    const raw = await this.withRequestTimeout(
      `${this.cpUrl}/v1/shares/${encodeURIComponent(cleanShare)}/files-index`,
      {
        method: "GET",
        headers: {
          "X-Agent-Key": key,
          Accept: "application/json",
        },
        timeoutMs: this.metaTimeoutMs,
        shareId: cleanShare,
      },
      async (response, signal) => {
        if (!response.ok) {
          throw await this.mapHttpError(response, signal, { shareId: cleanShare });
        }
        return await this.readJsonBody<Array<Record<string, unknown>>>(response, signal, {
          shareId: cleanShare,
        });
      },
    );

    if (!Array.isArray(raw)) {
      throw new TrApiError("API_ERROR", "Unexpected files-index response format.", {
        shareId: cleanShare,
      });
    }

    const items: TrFileIndexItem[] = [];
    for (const entry of raw) {
      if (typeof entry.path !== "string") continue;
      let normalized: string;
      try {
        normalized = normalizeRelativePath(entry.path);
      } catch {
        continue;
      }
      if (
        cleanPrefix &&
        normalized !== cleanPrefix &&
        !normalized.startsWith(`${cleanPrefix}/`)
      ) {
        continue;
      }
      items.push({
        path: normalized,
        sha256: typeof entry.sha256 === "string" ? entry.sha256 : "",
        size: typeof entry.size === "number" ? entry.size : 0,
        updatedAt: typeof entry.updated_at === "string" ? entry.updated_at : "",
        type: typeof entry.type === "string" ? entry.type : "sync-artifact",
        origin: typeof entry.origin === "string" ? entry.origin : "external",
      });
    }

    items.sort((a, b) => a.path.localeCompare(b.path));
    return items;
  }

  /**
   * Download a text file by relative path, enforcing the 1 MiB streaming size ceiling
   * and an end-to-end timeout covering both headers and body stream.
   */
  async readFile(shareId: string, rawPath: string): Promise<TrReadFileResult> {
    const cleanShare = validateShareRef(shareId);
    const cleanPath = normalizeRelativePath(rawPath);
    const key = this.requireKey(cleanShare);

    const url = `${this.cpUrl}/v1/shares/${encodeURIComponent(cleanShare)}/download?path=${encodeURIComponent(cleanPath)}`;
    return await this.withRequestTimeout(
      url,
      {
        method: "GET",
        headers: {
          "X-Agent-Key": key,
        },
        timeoutMs: this.ioTimeoutMs,
        shareId: cleanShare,
        path: cleanPath,
      },
      async (response, signal) => {
        if (!response.ok) {
          throw await this.mapHttpError(response, signal, { shareId: cleanShare, path: cleanPath });
        }

        const bytes = await readBodyBytesWithLimit(response, this.maxFileBytes, signal, {
          shareId: cleanShare,
          path: cleanPath,
        });

        const content = new TextDecoder("utf-8").decode(bytes);
        const sha256 =
          parseEtag(response.headers.get("etag")) ??
          createHash("sha256").update(bytes).digest("hex");
        const updatedAt = response.headers.get("x-updated-at");
        const mime = response.headers.get("content-type") ?? "text/plain; charset=utf-8";

        return {
          shareId: cleanShare,
          path: cleanPath,
          content,
          sha256,
          size: bytes.byteLength,
          updatedAt,
          mime,
        };
      },
    );
  }

  /**
   * Conditionally create or update a file via `PUT /v1/shares/{id}/sync-write`.
   * Always sends `If-None-Match: *` (create) or `If-Match: "<sha256>"` (update);
   * surfaces HTTP 412 as a typed `CONFLICT` error without blind overwrite.
   */
  async upsertFile(
    shareId: string,
    rawPath: string,
    content: string,
    options: TrUpsertOptions = {},
  ): Promise<TrUpsertFileResult> {
    const cleanShare = validateShareRef(shareId);
    const cleanPath = normalizeRelativePath(rawPath);
    const key = this.requireKey(cleanShare);

    const bodyBytes = Buffer.byteLength(content, "utf8");
    if (bodyBytes > this.maxFileBytes) {
      throw new TrApiError(
        "FILE_TOO_LARGE",
        `Content for '${cleanPath}' (${bodyBytes} bytes) exceeds maximum allowed size (${this.maxFileBytes} bytes).`,
        { shareId: cleanShare, path: cleanPath },
      );
    }

    const headers: Record<string, string> = {
      "X-Agent-Key": key,
      "Content-Type": options.contentType ?? "text/markdown; charset=utf-8",
      Accept: "application/json",
    };

    let created: boolean;
    if (typeof options.expectedSha256 === "string" && options.expectedSha256.trim().length > 0) {
      const cleanSha = parseEtag(options.expectedSha256) ?? options.expectedSha256.trim();
      headers["If-Match"] = `"${cleanSha}"`;
      created = false;
    } else if (options.ifNotExists === true || options.expectedSha256 === null) {
      headers["If-None-Match"] = "*";
      created = true;
    } else {
      const existing = (await this.listFiles(cleanShare)).find((item) => item.path === cleanPath);
      if (existing && existing.sha256) {
        headers["If-Match"] = `"${existing.sha256}"`;
        created = false;
      } else {
        headers["If-None-Match"] = "*";
        created = true;
      }
    }

    const url = `${this.cpUrl}/v1/shares/${encodeURIComponent(cleanShare)}/sync-write?path=${encodeURIComponent(cleanPath)}`;
    return await this.withRequestTimeout(
      url,
      {
        method: "PUT",
        headers,
        body: content,
        timeoutMs: this.ioTimeoutMs,
        shareId: cleanShare,
        path: cleanPath,
      },
      async (response, signal) => {
        if (!response.ok) {
          throw await this.mapHttpError(response, signal, { shareId: cleanShare, path: cleanPath });
        }

        const data = await this.readJsonBody<Record<string, unknown>>(response, signal, {
          shareId: cleanShare,
          path: cleanPath,
        });
        const sha256 =
          (typeof data.sha256 === "string" && data.sha256) ||
          parseEtag(response.headers.get("etag")) ||
          createHash("sha256").update(content, "utf8").digest("hex");
        const size = typeof data.size === "number" ? data.size : bodyBytes;
        const updatedAt =
          typeof data.updated_at === "string" ? data.updated_at : new Date().toISOString();

        return {
          shareId: cleanShare,
          path: cleanPath,
          sha256,
          size,
          updatedAt,
          created,
        };
      },
    );
  }

  /**
   * Conditionally delete a single file from a folder share via
   * `DELETE /v1/shares/{id}/sync-write?path=...` with mandatory `If-Match: "<sha256>"`.
   * Never calls `DELETE /v1/shares/{id}` (which deletes the entire share).
   * Falls back to `NOT_SUPPORTED` if `/v1/server/info` reports `sync_delete: false`
   * or the Control Plane answers HTTP 405.
   */
  async deleteFile(
    shareId: string,
    rawPath: string,
    options: TrDeleteOptions = {},
  ): Promise<TrDeleteFileResult> {
    const cleanShare = validateShareRef(shareId);
    const cleanPath = normalizeRelativePath(rawPath);
    const key = this.requireKey(cleanShare);

    const supported = await this.checkSyncDeleteSupported();
    if (!supported) {
      throw new TrApiError(
        "NOT_SUPPORTED",
        "Per-file deletion is not supported by this Team Relay Control Plane (sync_delete=false).",
        { shareId: cleanShare, path: cleanPath },
      );
    }

    let targetSha: string | null = null;
    if (options.expectedSha256 !== undefined) {
      const parsed = parseEtag(options.expectedSha256);
      if (!parsed || parsed === "*") {
        throw new TrApiError(
          "PRECONDITION_REQUIRED",
          "If-Match with a concrete sha256 is required for file deletion ('*' is not allowed).",
          { status: 428, shareId: cleanShare, path: cleanPath },
        );
      }
      targetSha = parsed;
    } else {
      const existing = (await this.listFiles(cleanShare)).find((item) => item.path === cleanPath);
      if (!existing) {
        throw new TrApiError("NOT_FOUND", `File not found: ${cleanPath}`, {
          status: 404,
          shareId: cleanShare,
          path: cleanPath,
        });
      }
      if (!existing.sha256) {
        throw new TrApiError(
          "PRECONDITION_REQUIRED",
          `Cannot delete '${cleanPath}': file index entry is missing sha256.`,
          { status: 428, shareId: cleanShare, path: cleanPath },
        );
      }
      targetSha = existing.sha256;
    }

    const url = `${this.cpUrl}/v1/shares/${encodeURIComponent(cleanShare)}/sync-write?path=${encodeURIComponent(cleanPath)}`;
    return await this.withRequestTimeout(
      url,
      {
        method: "DELETE",
        headers: {
          "X-Agent-Key": key,
          "If-Match": `"${targetSha}"`,
        },
        timeoutMs: this.ioTimeoutMs,
        shareId: cleanShare,
        path: cleanPath,
      },
      async (response, signal) => {
        if (!response.ok) {
          if (response.status === 405) {
            this.syncDeleteForcedUnsupported = true;
          }
          throw await this.mapHttpError(response, signal, { shareId: cleanShare, path: cleanPath });
        }
        response.body?.cancel().catch(() => {});
        return {
          deleted: true,
          shareId: cleanShare,
          path: cleanPath,
          sha256: targetSha,
        };
      },
    );
  }

  /**
   * Resolve a share's public web URL (and optional file URL) when web publishing is enabled.
   */
  async getWebShareUrl(shareId: string, rawPath?: string): Promise<TrWebShareUrlResult> {
    const cleanShare = validateShareRef(shareId);
    const cleanPath = rawPath !== undefined && rawPath !== "" ? normalizeRelativePath(rawPath) : null;
    const key = this.requireKey(cleanShare);

    const webOutcome = await this.withRequestTimeout(
      `${this.cpUrl}/v1/web/shares/${encodeURIComponent(cleanShare)}`,
      {
        method: "GET",
        headers: { "X-Agent-Key": key, Accept: "application/json" },
        timeoutMs: this.metaTimeoutMs,
        shareId: cleanShare,
        path: cleanPath ?? undefined,
      },
      async (response, signal) => {
        if (response.ok) {
          return {
            kind: "ok" as const,
            data: await this.readJsonBody<Record<string, unknown>>(response, signal, {
              shareId: cleanShare,
              path: cleanPath ?? undefined,
            }),
          };
        }
        if (response.status === 404) {
          response.body?.cancel().catch(() => {});
          return { kind: "not_found" as const };
        }
        throw await this.mapHttpError(response, signal, {
          shareId: cleanShare,
          path: cleanPath ?? undefined,
        });
      },
    );

    let slug: string | null = null;
    let explicitWebUrl: unknown = null;
    let published = false;

    if (webOutcome.kind === "ok") {
      if (
        webOutcome.data.web_published !== false &&
        typeof webOutcome.data.web_slug === "string" &&
        webOutcome.data.web_slug.trim()
      ) {
        slug = webOutcome.data.web_slug.trim();
        explicitWebUrl = webOutcome.data.web_url;
        published = true;
      }
    } else {
      try {
        const whoami = await this.fetchWhoAmIWithKey(key, cleanShare);
        if (
          whoami.share &&
          (whoami.share.id === cleanShare || whoami.share.web_slug === cleanShare) &&
          whoami.share.web_published &&
          whoami.share.web_slug?.trim()
        ) {
          slug = whoami.share.web_slug.trim();
          explicitWebUrl = whoami.share.web_url;
          published = true;
          this.rememberKeyForRef(slug, key);
        }
      } catch {
        // Private share without web publish metadata.
      }
    }

    const resolved =
      published && slug
        ? await this.resolveWebUrl(slug, explicitWebUrl, cleanPath)
        : { webUrl: null, webPublishDisabled: false };
    const effectivePublished = published && !resolved.webPublishDisabled;

    return {
      shareId: cleanShare,
      path: cleanPath,
      webUrl: effectivePublished ? resolved.webUrl : null,
      webSlug: slug,
      published: effectivePublished,
    };
  }

  /**
   * Start an RFC 8628 Device Authorization Flow session against `POST /v1/auth/device/start`.
   */
  async startDeviceAuth(options?: {
    clientName?: string;
    scopes?: string[];
    deviceLabel?: string;
    signal?: AbortSignal;
  }): Promise<TrDeviceStartResult> {
    const clientName = options?.clientName?.trim() || "BB Plugin (Team Relay)";
    const payload: Record<string, unknown> = { client_name: clientName };
    if (options?.scopes && options.scopes.length > 0) {
      payload.scopes = options.scopes;
    }
    if (options?.deviceLabel?.trim()) {
      payload.device_label = options.deviceLabel.trim();
    }

    return await this.withRequestTimeout(
      `${this.cpUrl}/v1/auth/device/start`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
        timeoutMs: this.metaTimeoutMs,
        signal: options?.signal,
      },
      async (response, signal) => {
        if (!response.ok) {
          throw await this.mapHttpError(response, signal, {});
        }
        const data = await this.readJsonBody<Record<string, unknown>>(response, signal, {});
        const deviceCode = typeof data.device_code === "string" ? data.device_code.trim() : "";
        const userCode = typeof data.user_code === "string" ? data.user_code.trim() : "";
        const verificationUri =
          typeof data.verification_uri === "string" ? data.verification_uri.trim() : "";
        const verificationUriComplete =
          typeof data.verification_uri_complete === "string"
            ? data.verification_uri_complete.trim()
            : "";
        const expiresIn =
          typeof data.expires_in === "number" && Number.isFinite(data.expires_in)
            ? Math.max(1, Math.trunc(data.expires_in))
            : 600;
        const interval =
          typeof data.interval === "number" && Number.isFinite(data.interval)
            ? Math.max(1, Math.trunc(data.interval))
            : 5;

        if (!deviceCode || !userCode || !verificationUri || !verificationUriComplete) {
          throw new TrApiError(
            "API_ERROR",
            "Control Plane returned an incomplete device authorization response.",
          );
        }

        // Validate verification URLs are safe http(s) URLs without embedded credentials.
        validateCpUrl(verificationUri);
        validateCpUrl(verificationUriComplete);

        return {
          deviceCode,
          userCode,
          verificationUri,
          verificationUriComplete,
          expiresIn,
          interval,
        };
      },
    );
  }

  /**
   * Poll an RFC 8628 Device Authorization Flow session against `POST /v1/auth/device/poll`.
   * Scrubs `deviceCode` from any surfaced error text.
   */
  async pollDeviceAuth(
    deviceCode: string,
    options?: { signal?: AbortSignal },
  ): Promise<TrDevicePollResult> {
    const cleanCode = deviceCode.trim();
    if (!cleanCode) {
      return { status: "expired_token", detail: "Device code is missing." };
    }

    try {
      return await this.withRequestTimeout(
        `${this.cpUrl}/v1/auth/device/poll`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ device_code: cleanCode }),
          timeoutMs: this.metaTimeoutMs,
          signal: options?.signal,
        },
        async (response, signal) => {
          if (response.status === 410) {
            let detail = "Device code has expired.";
            try {
              const data = await this.readJsonBody<Record<string, unknown>>(response, signal, {});
              if (typeof data.detail === "string" && data.detail.trim()) {
                detail = this.redact(data.detail.trim(), [cleanCode]);
              }
            } catch {
              // Use default expired message if body is not JSON.
            }
            return { status: "expired_token", detail };
          }

          if (!response.ok) {
            const err = await this.mapHttpError(response, signal, {});
            throw new TrApiError(err.code, this.redact(err.message, [cleanCode]), {
              status: err.status,
            });
          }

          const data = await this.readJsonBody<Record<string, unknown>>(response, signal, {});
          const status = typeof data.status === "string" ? data.status.trim() : "";

          if (status === "authorization_pending") {
            const interval =
              typeof data.interval === "number" && Number.isFinite(data.interval)
                ? Math.max(1, Math.trunc(data.interval))
                : 5;
            return { status: "authorization_pending", interval };
          }

          if (status === "slow_down") {
            const interval =
              typeof data.interval === "number" && Number.isFinite(data.interval)
                ? Math.max(1, Math.trunc(data.interval))
                : 10;
            return { status: "slow_down", interval };
          }

          if (status === "access_denied") {
            return { status: "access_denied" };
          }

          if (status === "expired_token") {
            const detail =
              typeof data.detail === "string" && data.detail.trim()
                ? this.redact(data.detail.trim(), [cleanCode])
                : "Device code has expired.";
            return { status: "expired_token", detail };
          }

          if (status === "approved") {
            const agentKey = typeof data.agent_key === "string" ? data.agent_key.trim() : "";
            const shareKeys: Record<string, string> = {};
            if (
              data.share_keys &&
              typeof data.share_keys === "object" &&
              !Array.isArray(data.share_keys)
            ) {
              for (const [k, v] of Object.entries(data.share_keys as Record<string, unknown>)) {
                if (typeof v === "string" && k.trim() && v.trim()) {
                  shareKeys[k.trim()] = v.trim();
                }
              }
            }
            const resolvedPrimaryKey = agentKey || Object.values(shareKeys)[0] || "";
            if (!resolvedPrimaryKey) {
              throw new TrApiError(
                "API_ERROR",
                "Control Plane approved the session but did not return an agent key.",
              );
            }
            const userEmail =
              typeof data.user_email === "string" && data.user_email.trim()
                ? data.user_email.trim()
                : null;
            const rawShares = Array.isArray(data.shares) ? data.shares : [];
            const shares: TrDeviceApprovedShare[] = [];
            for (const item of rawShares) {
              if (!item || typeof item !== "object" || Array.isArray(item)) continue;
              const rec = item as Record<string, unknown>;
              const id = typeof rec.id === "string" ? rec.id.trim() : "";
              if (!id) continue;
              shares.push({
                id,
                name:
                  typeof rec.name === "string" && rec.name.trim()
                    ? rec.name.trim()
                    : typeof rec.path === "string" && rec.path.trim()
                      ? rec.path.trim()
                      : id,
                path: typeof rec.path === "string" ? rec.path : null,
                kind: typeof rec.kind === "string" ? rec.kind : "folder",
                scopes: Array.isArray(rec.scopes)
                  ? rec.scopes.filter((s): s is string => typeof s === "string")
                  : [],
                webSlug:
                  typeof rec.web_slug === "string" && rec.web_slug.trim()
                    ? rec.web_slug.trim()
                    : null,
                webPublished: Boolean(rec.web_published),
              });
            }

            return {
              status: "approved",
              agentKey: resolvedPrimaryKey,
              shareKeys,
              userEmail,
              shares,
            };
          }

          throw new TrApiError(
            "API_ERROR",
            `Unexpected device authorization poll status: ${this.redact(status || "empty", [cleanCode])}`,
          );
        },
      );
    } catch (err) {
      if (err instanceof TrApiError) {
        throw new TrApiError(err.code, this.redact(err.message, [cleanCode]), {
          status: err.status,
          shareId: err.shareId,
          path: err.path,
        });
      }
      throw err;
    }
  }

  /**
   * Best-effort self-revoke a single agent key via `DELETE /v1/agent-keys/self`.
   * Returns `true` when the server confirms revocation, `false` otherwise.
   */
  async revokeSelfKey(agentKey: string): Promise<boolean> {
    const cleanKey = agentKey.trim();
    if (!cleanKey) return false;
    try {
      return await this.withRequestTimeout(
        `${this.cpUrl}/v1/agent-keys/self`,
        {
          method: "DELETE",
          headers: {
            "X-Agent-Key": cleanKey,
            Accept: "application/json",
          },
          timeoutMs: this.metaTimeoutMs,
        },
        async (response) => {
          response.body?.cancel().catch(() => {});
          return response.ok;
        },
      );
    } catch {
      return false;
    }
  }

  /**
   * Return all unique configured agent keys (`agentKey` + `shareKeys`).
   */
  getUniqueConfiguredKeys(): string[] {
    const uniqueKeys = new Set<string>();
    if (this.agentKey) uniqueKeys.add(this.agentKey);
    for (const key of Object.values(this.shareKeys)) {
      if (key) uniqueKeys.add(key);
    }
    return [...uniqueKeys];
  }

  /**
   * Best-effort revoke every unique key configured on this client (`agentKey` + `shareKeys`).
   */
  async revokeAllConfiguredKeys(): Promise<TrRevokeKeysResult> {
    const uniqueKeys = this.getUniqueConfiguredKeys();
    let revoked = 0;
    for (const key of uniqueKeys) {
      if (await this.revokeSelfKey(key)) {
        revoked += 1;
      }
    }
    return { attempted: uniqueKeys.length, revoked };
  }
}

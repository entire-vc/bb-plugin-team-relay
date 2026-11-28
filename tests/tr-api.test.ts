import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CP_URL,
  normalizePrefix,
  normalizeRelativePath,
  normalizeWebPublishBaseUrl,
  parseEtag,
  parseShareKeys,
  redactSecrets,
  TrApiClient,
  TrApiError,
  validateShareRef,
} from "../src/client/tr-api";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("TrApiClient security and contract", () => {
  const SECRET_A = "tr_agent_super_secret_key_alpha_12345";
  const SECRET_B = "tr_agent_super_secret_key_beta_67890";

  it("uses https://cp.tr.entire.vc by default, validates web_publish_domain values, and parses multi-share keys", () => {
    const client = new TrApiClient({ agentKey: SECRET_A });
    expect(client.cpUrl).toBe(DEFAULT_CP_URL);
    expect(client.cpUrl).toBe("https://cp.tr.entire.vc");

    const ruClient = new TrApiClient({ cpUrl: "https://cp.teamrelay.ru/", agentKey: SECRET_A });
    expect(ruClient.cpUrl).toBe("https://cp.teamrelay.ru");

    expect(normalizeWebPublishBaseUrl("docs.entire.vc")).toBe("https://docs.entire.vc");
    expect(normalizeWebPublishBaseUrl("docs.teamrelay.ru")).toBe("https://docs.teamrelay.ru");
    expect(normalizeWebPublishBaseUrl("https://docs.example.com/")).toBe("https://docs.example.com");
    expect(normalizeWebPublishBaseUrl("http://localhost:3000/")).toBe("http://localhost:3000");
    expect(normalizeWebPublishBaseUrl("docs.internal:8443")).toBe("https://docs.internal:8443");
    expect(normalizeWebPublishBaseUrl("https://wiki.acme.internal/docs/")).toBe(
      "https://wiki.acme.internal/docs",
    );
    expect(normalizeWebPublishBaseUrl("")).toBeNull();
    expect(normalizeWebPublishBaseUrl(null)).toBeNull();
    expect(normalizeWebPublishBaseUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeWebPublishBaseUrl("ftp://docs.example.com")).toBeNull();
    expect(normalizeWebPublishBaseUrl("//evil.example.com")).toBeNull();
    expect(normalizeWebPublishBaseUrl("https://user:pass@docs.example.com")).toBeNull();
    expect(normalizeWebPublishBaseUrl("https://docs.example.com?x=1")).toBeNull();

    const parsed = parseShareKeys(`share-a:${SECRET_A}, share-b:${SECRET_B}\nshare-c:tr_agent_c:extra`);
    expect(parsed).toEqual({
      "share-a": SECRET_A,
      "share-b": SECRET_B,
      "share-c": "tr_agent_c:extra",
    });
  });

  it("rejects path traversal, leading slash, NUL bytes, backslashes, and bad share refs", () => {
    const badPaths = [
      "",
      "/etc/passwd",
      "../secret.md",
      "notes/../../secret.md",
      "./notes.md",
      "notes/./a.md",
      "notes//a.md",
      "notes/bad\0name.md",
      "notes\\windows.md",
      "notes/",
    ];
    for (const bad of badPaths) {
      expect(() => normalizeRelativePath(bad)).toThrow(TrApiError);
    }
    expect(normalizeRelativePath("notes/team/plan.md")).toBe("notes/team/plan.md");
    expect(normalizePrefix("notes/team/")).toBe("notes/team");
    expect(() => normalizePrefix("../escape")).toThrow(TrApiError);
    expect(() => validateShareRef("../other")).toThrow(TrApiError);
    expect(() => validateShareRef("share/nested")).toThrow(TrApiError);
    expect(validateShareRef("550e8400-e29b-41d4-a716-446655440000")).toBe(
      "550e8400-e29b-41d4-a716-446655440000",
    );
  });

  it("sends X-Agent-Key (never Authorization Bearer) across listShares, listFiles, readFile, upsertFile", async () => {
    const requests: Array<{ method: string; url: string; headers: Headers; body: string }> = [];
    const noteBody = "# Hello Team Relay\n";
    const noteSha = createHash("sha256").update(noteBody, "utf8").digest("hex");

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === "string" ? init.body : "";
      requests.push({ method, url, headers, body });

      expect(headers.get("authorization")).toBeNull();

      if (url.endsWith("/v1/server/info")) {
        return jsonResponse({
          features: {
            web_publish_enabled: true,
            web_publish_domain: "docs.entire.vc",
            sync_delete: true,
          },
        });
      }

      if (url.endsWith("/v1/web/shares/team-docs/agent-key")) {
        expect(headers.get("x-agent-key")).toBe(SECRET_A);
        return jsonResponse({
          id: "key-1",
          label: "Team Docs",
          share_id: "share-uuid-1",
          scopes: ["read", "write"],
          expires_at: null,
          last_used_at: null,
        });
      }
      if (url.endsWith("/v1/web/shares/team-docs")) {
        return jsonResponse({
          id: "share-uuid-1",
          kind: "folder",
          path: "Team Docs Vault",
          visibility: "public",
          web_slug: "team-docs",
        });
      }
      if (url.endsWith("/v1/web/shares/private-uuid-2/agent-key")) {
        expect(headers.get("x-agent-key")).toBe(SECRET_B);
        return jsonResponse({
          id: "key-2",
          label: "Private Vault",
          share_id: "private-uuid-2",
          scopes: ["read"],
          expires_at: null,
          last_used_at: null,
        });
      }
      if (url.endsWith("/v1/web/shares/private-uuid-2")) {
        return jsonResponse({ detail: "Not found" }, 404);
      }
      if (url.endsWith("/v1/shares/private-uuid-2/files-index")) {
        expect(headers.get("x-agent-key")).toBe(SECRET_B);
        return jsonResponse([
          { path: "inbox/todo.md", sha256: noteSha, size: noteBody.length, updated_at: "2026-11-25T10:00:00Z" },
        ]);
      }
      if (url.endsWith("/v1/shares/share-uuid-1/files-index")) {
        return jsonResponse([
          { path: "notes/readme.md", sha256: noteSha, size: noteBody.length, updated_at: "2026-11-25T10:00:00Z" },
          { path: "other/log.md", sha256: noteSha, size: 10, updated_at: "2026-11-25T10:00:00Z" },
        ]);
      }
      if (url.includes("/v1/shares/share-uuid-1/download?path=notes%2Freadme.md")) {
        return new Response(noteBody, {
          status: 200,
          headers: {
            "Content-Type": "text/markdown; charset=utf-8",
            ETag: `"${noteSha}"`,
            "X-Updated-At": "2026-11-25T10:00:00Z",
          },
        });
      }
      if (url.includes("/v1/shares/share-uuid-1/sync-write?path=notes%2Fnew.md")) {
        expect(headers.get("if-none-match")).toBe("*");
        expect(headers.get("if-match")).toBeNull();
        const sha = createHash("sha256").update(body, "utf8").digest("hex");
        return jsonResponse(
          { path: "notes/new.md", sha256: sha, size: body.length, updated_at: "2026-11-25T11:00:00Z" },
          200,
          { ETag: `"${sha}"` },
        );
      }
      if (url.includes("/v1/shares/share-uuid-1/sync-write?path=notes%2Freadme.md")) {
        expect(headers.get("if-match")).toBe(`"${noteSha}"`);
        expect(headers.get("if-none-match")).toBeNull();
        const sha = createHash("sha256").update(body, "utf8").digest("hex");
        return jsonResponse({
          path: "notes/readme.md",
          sha256: sha,
          size: body.length,
          updated_at: "2026-11-25T11:05:00Z",
        });
      }
      return jsonResponse({ detail: `Unhandled mock route: ${method} ${url}` }, 404);
    };

    const client = new TrApiClient({
      cpUrl: "https://cp.tr.entire.vc",
      agentKey: SECRET_A,
      shareKeys: `team-docs:${SECRET_A},private-uuid-2:${SECRET_B}`,
      fetchImpl,
    });

    const shares = await client.listShares();
    expect(shares.errors).toEqual({});
    expect(shares.shares).toHaveLength(2);
    expect(shares.shares[0]).toMatchObject({
      shareId: "share-uuid-1",
      name: "Team Docs Vault",
      slug: "team-docs",
      webUrl: "https://docs.entire.vc/team-docs",
    });
    expect(shares.shares[1]).toMatchObject({
      shareId: "private-uuid-2",
      name: "Private Vault",
      slug: null,
      webUrl: null,
      fileCount: 1,
    });

    const filteredFiles = await client.listFiles("share-uuid-1", "notes");
    expect(filteredFiles.map((f) => f.path)).toEqual(["notes/readme.md"]);

    const read = await client.readFile("share-uuid-1", "notes/readme.md");
    expect(read.content).toBe(noteBody);
    expect(read.sha256).toBe(noteSha);
    expect(read.updatedAt).toBe("2026-11-25T10:00:00Z");

    const created = await client.upsertFile("share-uuid-1", "notes/new.md", "# New\n", {
      ifNotExists: true,
    });
    expect(created.created).toBe(true);

    const updated = await client.upsertFile("share-uuid-1", "notes/readme.md", "# Updated\n", {
      expectedSha256: noteSha,
    });
    expect(updated.created).toBe(false);

    const webUrl = await client.getWebShareUrl("team-docs", "notes/readme.md");
    expect(webUrl).toEqual({
      shareId: "team-docs",
      path: "notes/readme.md",
      webUrl: "https://docs.entire.vc/team-docs/notes/readme.md",
      webSlug: "team-docs",
      published: true,
    });
  });

  it("auto-discovers a single share via GET /v1/web/agent-key when defaultShareId is omitted", async () => {
    const client = new TrApiClient({
      agentKey: SECRET_A,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url === "https://cp.tr.entire.vc/v1/server/info") {
          return jsonResponse({
            features: {
              web_publish_enabled: true,
              web_publish_domain: "docs.entire.vc",
            },
          });
        }
        expect(url).toBe("https://cp.tr.entire.vc/v1/web/agent-key");
        expect(new Headers(init?.headers).get("x-agent-key")).toBe(SECRET_A);
        return jsonResponse({
          id: "k1",
          label: "Default Key",
          share_id: "auto-share-1",
          scopes: ["read", "write"],
          expires_at: null,
          last_used_at: null,
          share: {
            id: "auto-share-1",
            kind: "folder",
            path: "Engineering Notes",
            web_slug: "eng-notes",
            web_published: true,
          },
        });
      },
    });

    const result = await client.listShares();
    expect(result.errors).toEqual({});
    expect(result.shares).toHaveLength(1);
    expect(result.shares[0]).toMatchObject({
      shareId: "auto-share-1",
      name: "Engineering Notes",
      webUrl: "https://docs.entire.vc/eng-notes",
    });
  });

  it("raises CONFLICT on HTTP 412 without blind retry or overwrite", async () => {
    let putCount = 0;
    const client = new TrApiClient({
      agentKey: SECRET_A,
      fetchImpl: async () => {
        putCount += 1;
        return jsonResponse({ detail: "ETag mismatch" }, 412);
      },
    });

    await expect(
      client.upsertFile("share-1", "doc.md", "content", { expectedSha256: "stalehash" }),
    ).rejects.toMatchObject({
      name: "TrApiError",
      code: "CONFLICT",
      status: 412,
    });
    expect(putCount).toBe(1);
  });

  it("deletes a file via conditional DELETE /sync-write with If-Match and maps 404/412/428/NOT_SUPPORTED", async () => {
    const deleteCalls: Array<{ url: string; ifMatch: string | null }> = [];
    const noteSha = createHash("sha256").update("# Old\n", "utf8").digest("hex");

    const client = new TrApiClient({
      agentKey: SECRET_A,
      fetchImpl: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const headers = new Headers(init?.headers);

        if (method === "GET" && url.endsWith("/v1/server/info")) {
          return jsonResponse({ features: { sync_delete: true } });
        }
        if (method === "GET" && url.endsWith("/v1/shares/share-1/files-index")) {
          return jsonResponse([
            { path: "notes/old.md", sha256: noteSha, size: 6, updated_at: "2026-11-25T10:00:00Z" },
          ]);
        }
        if (method === "DELETE" && url.includes("/v1/shares/share-1/sync-write")) {
          const ifMatch = headers.get("if-match");
          deleteCalls.push({ url, ifMatch });
          if (url.includes("path=notes%2Fstale.md")) {
            return jsonResponse({ detail: "sha256 mismatch" }, 412);
          }
          if (url.includes("path=notes%2Fprecond.md")) {
            return jsonResponse({ detail: "If-Match required" }, 428);
          }
          if (url.includes("path=notes%2Fmissing.md")) {
            return jsonResponse({ detail: "File not found" }, 404);
          }
          expect(ifMatch).toBe(`"${noteSha}"`);
          return new Response(null, { status: 204 });
        }
        return jsonResponse({ detail: `Unexpected ${method} ${url}` }, 404);
      },
    });

    // Traversal still rejected before any HTTP call.
    await expect(client.deleteFile("share-1", "../escape.md")).rejects.toMatchObject({
      code: "INVALID_PATH",
    });

    // Wildcard If-Match rejected locally with PRECONDITION_REQUIRED.
    await expect(
      client.deleteFile("share-1", "notes/old.md", { expectedSha256: "*" }),
    ).rejects.toMatchObject({ code: "PRECONDITION_REQUIRED", status: 428 });

    // Resolves sha256 from files-index and sends conditional DELETE /sync-write (never DELETE /shares/{id}).
    const ok = await client.deleteFile("share-1", "notes/old.md");
    expect(ok).toEqual({
      deleted: true,
      shareId: "share-1",
      path: "notes/old.md",
      sha256: noteSha,
    });
    expect(deleteCalls[0]?.url).toBe(
      "https://cp.tr.entire.vc/v1/shares/share-1/sync-write?path=notes%2Fold.md",
    );

    // Maps 412, 428, and 404 accurately.
    await expect(
      client.deleteFile("share-1", "notes/stale.md", { expectedSha256: noteSha }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 412 });
    await expect(
      client.deleteFile("share-1", "notes/precond.md", { expectedSha256: noteSha }),
    ).rejects.toMatchObject({ code: "PRECONDITION_REQUIRED", status: 428 });
    await expect(
      client.deleteFile("share-1", "notes/missing.md", { expectedSha256: noteSha }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    // Older Control Plane reporting features.sync_delete === false falls back to NOT_SUPPORTED without issuing DELETE.
    let legacyDeleteAttempted = false;
    const legacyClient = new TrApiClient({
      agentKey: SECRET_A,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (init?.method === "DELETE") legacyDeleteAttempted = true;
        if (url.endsWith("/v1/server/info")) {
          return jsonResponse({ features: { sync_delete: false } });
        }
        return jsonResponse({}, 404);
      },
    });
    await expect(
      legacyClient.deleteFile("share-1", "notes/old.md", { expectedSha256: noteSha }),
    ).rejects.toMatchObject({ code: "NOT_SUPPORTED" });
    expect(legacyDeleteAttempted).toBe(false);
  });

  it("aliases slug-keyed shareKeys to the resolved canonical UUID without a global agentKey", async () => {
    const client = new TrApiClient({
      shareKeys: `my-slug:${SECRET_A}`,
      fetchImpl: async (input, init) => {
        const url = String(input);
        const key = new Headers(init?.headers).get("x-agent-key");
        expect(key).toBe(SECRET_A);
        if (url.endsWith("/v1/web/shares/my-slug/agent-key")) {
          return jsonResponse({
            id: "k1",
            label: "Slug Share",
            share_id: "11111111-2222-3333-4444-555555555555",
            scopes: ["read", "write"],
            expires_at: null,
            last_used_at: null,
          });
        }
        if (url.endsWith("/v1/web/shares/my-slug")) {
          return jsonResponse({
            id: "11111111-2222-3333-4444-555555555555",
            kind: "folder",
            path: "My Slug Vault",
            visibility: "public",
            web_slug: "my-slug",
          });
        }
        if (url.endsWith("/v1/shares/11111111-2222-3333-4444-555555555555/files-index")) {
          return jsonResponse([
            { path: "a.md", sha256: "abc", size: 3, updated_at: "2026-11-25T10:00:00Z" },
          ]);
        }
        return jsonResponse({}, 404);
      },
    });

    const listed = await client.listShares();
    expect(listed.errors).toEqual({});
    expect(listed.shares[0]?.shareId).toBe("11111111-2222-3333-4444-555555555555");

    // Subsequent call by canonical UUID must still resolve the slug's key instead of UNCONFIGURED.
    const files = await client.listFiles("11111111-2222-3333-4444-555555555555");
    expect(files.map((f) => f.path)).toEqual(["a.md"]);
  });

  it("enforces streaming 1 MiB cutoff without Content-Length and aborts hanging body streams on timeout", async () => {
    // 1. Streaming cutoff without Content-Length: stops reading immediately once 1 MiB is exceeded.
    let chunksPulled = 0;
    let streamCancelled = false;
    const chunk256KiB = new Uint8Array(256 * 1024).fill(65);
    const streamClient = new TrApiClient({
      agentKey: SECRET_A,
      fetchImpl: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              chunksPulled += 1;
              if (chunksPulled <= 20) {
                controller.enqueue(chunk256KiB);
              } else {
                controller.close();
              }
            },
            cancel() {
              streamCancelled = true;
            },
          }),
          { status: 200 },
        ),
    });

    await expect(streamClient.readFile("share-1", "huge.md")).rejects.toMatchObject({
      code: "FILE_TOO_LARGE",
    });
    expect(streamCancelled).toBe(true);
    // 4 * 256 KiB = 1 MiB; 5th chunk trips the limit and cancels before pulling anywhere near 20 chunks.
    expect(chunksPulled).toBeLessThanOrEqual(6);

    // 2. Hanging body stream after immediate headers: aborts within ioTimeoutMs.
    const startedAt = Date.now();
    let hangingCancelled = false;
    const bodyTimeoutClient = new TrApiClient({
      agentKey: SECRET_A,
      ioTimeoutMs: 60,
      fetchImpl: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("partial..."));
            },
            cancel() {
              hangingCancelled = true;
            },
          }),
          { status: 200 },
        ),
    });

    await expect(bodyTimeoutClient.readFile("share-1", "hang.md")).rejects.toMatchObject({
      code: "TIMEOUT",
    });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(hangingCancelled).toBe(true);
  });

  it("enforces the 1 MiB text file size limit on both readFile and upsertFile", async () => {
    const oversized = "a".repeat(1024 * 1024 + 1);
    const client = new TrApiClient({
      agentKey: SECRET_A,
      fetchImpl: async () =>
        new Response(oversized, {
          status: 200,
          headers: { "Content-Length": String(oversized.length) },
        }),
    });

    await expect(client.readFile("share-1", "big.md")).rejects.toMatchObject({
      code: "FILE_TOO_LARGE",
    });
    await expect(
      client.upsertFile("share-1", "big.md", oversized, { ifNotExists: true }),
    ).rejects.toMatchObject({
      code: "FILE_TOO_LARGE",
    });
  });

  it("aborts timed-out requests and redacts agent keys from all error messages", async () => {
    const timeoutClient = new TrApiClient({
      agentKey: SECRET_A,
      metaTimeoutMs: 25,
      fetchImpl: async (_input, init) =>
        await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    });

    await expect(timeoutClient.listFiles("share-1")).rejects.toMatchObject({
      code: "TIMEOUT",
    });

    const leakingClient = new TrApiClient({
      agentKey: SECRET_A,
      shareKeys: `s2:${SECRET_B}`,
      fetchImpl: async () =>
        jsonResponse({ detail: `Rejected key ${SECRET_A} and ${SECRET_B} and tr_agent_other999` }, 401),
    });

    try {
      await leakingClient.listFiles("share-1");
      expect.unreachable("Expected AUTH_ERROR");
    } catch (err) {
      expect(err).toBeInstanceOf(TrApiError);
      const message = (err as Error).message;
      expect(message).not.toContain(SECRET_A);
      expect(message).not.toContain(SECRET_B);
      expect(message).not.toContain("tr_agent_other999");
      expect(message).toContain("[REDACTED]");
    }

    expect(redactSecrets(`leak ${SECRET_A}`, [SECRET_A])).toBe("leak [REDACTED]");
  });

  it("strips proxy content-encoding suffixes (-gzip, -br, -deflate, -zstd) from sha256 ETags", async () => {
    const rawSha = createHash("sha256").update("# Large note body", "utf8").digest("hex");
    expect(parseEtag(`"${rawSha}-gzip"`)).toBe(rawSha);
    expect(parseEtag(`W/"${rawSha}-br"`)).toBe(rawSha);
    expect(parseEtag(`"${rawSha}-zstd"`)).toBe(rawSha);
    expect(parseEtag(`"${rawSha}"`)).toBe(rawSha);
    expect(parseEtag("short-tag-gzip")).toBe("short-tag-gzip");

    let seenIfMatch: string | null = null;
    const client = new TrApiClient({
      agentKey: SECRET_A,
      fetchImpl: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url.includes("/download?")) {
          return new Response("# Large note body", {
            status: 200,
            headers: {
              ETag: `"${rawSha}-gzip"`,
              "X-Updated-At": "2026-11-25T19:50:00Z",
              "Content-Type": "text/markdown; charset=utf-8",
            },
          });
        }
        if (method === "PUT" && url.includes("/sync-write?")) {
          seenIfMatch = new Headers(init?.headers).get("if-match");
          return jsonResponse({
            path: "notes/large.md",
            sha256: "nextsha",
            size: 20,
            updated_at: "2026-11-25T19:51:00Z",
          });
        }
        return jsonResponse({}, 404);
      },
    });

    const doc = await client.readFile("share-1", "notes/large.md");
    expect(doc.sha256).toBe(rawSha);
    await client.upsertFile("share-1", "notes/large.md", "# Updated", {
      expectedSha256: doc.sha256,
    });
    expect(seenIfMatch).toBe(`"${rawSha}"`);
  });

  it("resolves Entire web share URL from /v1/server/info web_publish_domain instead of stripping cp. to tr.entire.vc", async () => {
    const shareUuid = "9a1c2d3e-4f5a-6b7c-8d9e-0123456789ab";
    const slug = "clipboard-check-quiet-meadow";
    const client = new TrApiClient({
      cpUrl: "https://cp.tr.entire.vc",
      agentKey: SECRET_A,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === "https://cp.tr.entire.vc/v1/server/info") {
          return jsonResponse({
            id: "relay_cp_2026_02_19",
            name: "EVC Team Relay",
            version: "0.1.0",
            edition: "enterprise",
            relay_url: "wss://tr.entire.vc",
            features: {
              web_publish_enabled: true,
              web_publish_domain: "docs.entire.vc",
              sync_write_origin: true,
              sync_delete: true,
            },
          });
        }
        if (url === `https://cp.tr.entire.vc/v1/web/shares/${shareUuid}`) {
          return jsonResponse({ detail: "Share not found or not published" }, 404);
        }
        if (url === "https://cp.tr.entire.vc/v1/web/agent-key") {
          return jsonResponse({
            id: "key-qa",
            label: "Clipboard test",
            share_id: shareUuid,
            scopes: ["read", "write"],
            expires_at: null,
            last_used_at: null,
            share: {
              id: shareUuid,
              kind: "folder",
              path: "Clipboard test",
              web_slug: slug,
              web_published: true,
            },
          });
        }
        return jsonResponse({ detail: `Unhandled ${url}` }, 404);
      },
    });

    const listed = await client.listShares();
    expect(listed.shares[0]?.webUrl).toBe(`https://docs.entire.vc/${slug}`);
    expect(listed.shares[0]?.webUrl).not.toContain("tr.entire.vc");

    const fileUrl = await client.getWebShareUrl(shareUuid, "clipboard-test.md");
    expect(fileUrl).toEqual({
      shareId: shareUuid,
      path: "clipboard-test.md",
      webUrl: `https://docs.entire.vc/${slug}/clipboard-test.md`,
      webSlug: slug,
      published: true,
    });
  });

  it("resolves RU, self-hosted, disabled, and missing web_publish_domain without guessing domains", async () => {
    // 1. RU Control Plane: cp.teamrelay.ru -> docs.teamrelay.ru (NOT teamrelay.ru).
    const ruClient = new TrApiClient({
      cpUrl: "https://cp.teamrelay.ru",
      shareKeys: `ru-uuid-1:${SECRET_A}`,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url === "https://cp.teamrelay.ru/v1/server/info") {
          return jsonResponse({
            relay_url: "wss://r.teamrelay.ru",
            features: {
              web_publish_enabled: true,
              web_publish_domain: "docs.teamrelay.ru",
              sync_delete: true,
            },
          });
        }
        expect(new Headers(init?.headers).get("x-agent-key")).toBe(SECRET_A);
        if (url === "https://cp.teamrelay.ru/v1/web/shares/ru-uuid-1/agent-key") {
          return jsonResponse({
            id: "k-ru",
            label: "RU Docs",
            share_id: "ru-uuid-1",
            scopes: ["read"],
            expires_at: null,
            last_used_at: null,
          });
        }
        if (url === "https://cp.teamrelay.ru/v1/web/shares/ru-uuid-1") {
          return jsonResponse({ detail: "Not found" }, 404);
        }
        if (url === "https://cp.teamrelay.ru/v1/shares/ru-uuid-1/files-index") {
          return jsonResponse([]);
        }
        if (url === "https://cp.teamrelay.ru/v1/web/agent-key") {
          return jsonResponse({
            id: "k-ru",
            label: "RU Docs",
            share_id: "ru-uuid-1",
            scopes: ["read"],
            expires_at: null,
            last_used_at: null,
            share: {
              id: "ru-uuid-1",
              kind: "folder",
              path: "RU Vault",
              web_slug: "ru-vault",
              web_published: true,
            },
          });
        }
        return jsonResponse({}, 404);
      },
    });

    const ruShares = await ruClient.listShares();
    expect(ruShares.shares[0]).toMatchObject({
      shareId: "ru-uuid-1",
      slug: "ru-vault",
      webUrl: "https://docs.teamrelay.ru/ru-vault",
    });
    // Per-share shareKeys (no global agentKey) must also resolve UUID web share URLs.
    const ruFileUrl = await ruClient.getWebShareUrl("ru-uuid-1", "guides/hello world.md");
    expect(ruFileUrl).toEqual({
      shareId: "ru-uuid-1",
      path: "guides/hello world.md",
      webUrl: "https://docs.teamrelay.ru/ru-vault/guides/hello%20world.md",
      webSlug: "ru-vault",
      published: true,
    });

    // 2. Self-hosted with custom scheme, port, and path prefix.
    const selfHostedClient = new TrApiClient({
      cpUrl: "http://cp.corp.local:8000",
      agentKey: SECRET_A,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === "http://cp.corp.local:8000/v1/server/info") {
          return jsonResponse({
            features: {
              web_publish_enabled: true,
              web_publish_domain: "https://wiki.corp.local:8443/published/",
            },
          });
        }
        if (url === "http://cp.corp.local:8000/v1/web/shares/corp-kb") {
          return jsonResponse({
            id: "corp-uuid",
            kind: "folder",
            path: "Corp KB",
            visibility: "public",
            web_slug: "corp-kb",
          });
        }
        return jsonResponse({}, 404);
      },
    });
    const selfHostedUrl = await selfHostedClient.getWebShareUrl("corp-kb", "handbook.md");
    expect(selfHostedUrl).toEqual({
      shareId: "corp-kb",
      path: "handbook.md",
      webUrl: "https://wiki.corp.local:8443/published/corp-kb/handbook.md",
      webSlug: "corp-kb",
      published: true,
    });

    // 3. Self-hosted with web publishing explicitly disabled -> never fabricates a URL.
    const disabledClient = new TrApiClient({
      cpUrl: "https://cp.private.example",
      agentKey: SECRET_A,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === "https://cp.private.example/v1/server/info") {
          return jsonResponse({
            features: {
              web_publish_enabled: false,
              web_publish_domain: null,
            },
          });
        }
        if (url === "https://cp.private.example/v1/web/shares/share-x") {
          return jsonResponse({ detail: "Web publishing is not enabled" }, 404);
        }
        if (url === "https://cp.private.example/v1/web/agent-key") {
          return jsonResponse({
            id: "k-priv",
            label: "Priv",
            share_id: "share-x",
            scopes: ["read"],
            expires_at: null,
            last_used_at: null,
            share: {
              id: "share-x",
              kind: "folder",
              path: "Priv",
              web_slug: "stale-slug",
              web_published: true,
            },
          });
        }
        return jsonResponse({}, 404);
      },
    });
    const disabledRes = await disabledClient.getWebShareUrl("share-x", "a.md");
    expect(disabledRes).toEqual({
      shareId: "share-x",
      path: "a.md",
      webUrl: null,
      webSlug: "stale-slug",
      published: false,
    });

    // 4. Transient /v1/server/info outage returns webUrl: null (never guesses) and retries on recovery.
    let infoCalls = 0;
    const retryClient = new TrApiClient({
      cpUrl: "https://cp.selfhosted.example",
      agentKey: SECRET_A,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === "https://cp.selfhosted.example/v1/server/info") {
          infoCalls += 1;
          if (infoCalls === 1) {
            return jsonResponse({ detail: "Service unavailable" }, 503);
          }
          return jsonResponse({
            features: {
              web_publish_enabled: true,
              web_publish_domain: "publish.selfhosted.example",
            },
          });
        }
        if (url === "https://cp.selfhosted.example/v1/web/shares/kb") {
          return jsonResponse({
            id: "kb-uuid",
            kind: "folder",
            path: "KB",
            visibility: "public",
            web_slug: "kb",
          });
        }
        return jsonResponse({}, 404);
      },
    });
    const firstAttempt = await retryClient.getWebShareUrl("kb", "doc.md");
    expect(firstAttempt).toEqual({
      shareId: "kb",
      path: "doc.md",
      webUrl: null,
      webSlug: "kb",
      published: true,
    });
    const secondAttempt = await retryClient.getWebShareUrl("kb", "doc.md");
    expect(secondAttempt).toEqual({
      shareId: "kb",
      path: "doc.md",
      webUrl: "https://publish.selfhosted.example/kb/doc.md",
      webSlug: "kb",
      published: true,
    });
    expect(infoCalls).toBe(2);

    // 5. Explicit web_url returned by Control Plane on share metadata is honored directly.
    const explicitUrlClient = new TrApiClient({
      cpUrl: "https://cp.custom.example",
      agentKey: SECRET_A,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === "https://cp.custom.example/v1/web/shares/direct") {
          return jsonResponse({
            id: "direct-uuid",
            kind: "folder",
            path: "Direct",
            visibility: "public",
            web_slug: "direct",
            web_url: "https://pages.custom.example/direct/",
          });
        }
        return jsonResponse({}, 404);
      },
    });
    const directRes = await explicitUrlClient.getWebShareUrl("direct", "intro.md");
    expect(directRes).toEqual({
      shareId: "direct",
      path: "intro.md",
      webUrl: "https://pages.custom.example/direct/intro.md",
      webSlug: "direct",
      published: true,
    });
  });

  it("executes RFC 8628 Device Flow start/poll, redacts device_code, and revokes all keys on disconnect", async () => {
    const DEVICE_CODE = "dev_code_super_secret_token_999";
    let pollStep = 0;
    const revokedKeys: string[] = [];

    const client = new TrApiClient({
      cpUrl: "https://cp.tr.entire.vc",
      agentKey: SECRET_A,
      shareKeys: `share-1:${SECRET_A},share-2:${SECRET_B}`,
      fetchImpl: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";

        if (method === "POST" && url === "https://cp.tr.entire.vc/v1/auth/device/start") {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          expect(body.client_name).toBe("BB Plugin (Team Relay)");
          return jsonResponse({
            device_code: DEVICE_CODE,
            user_code: "ABCD-2345",
            verification_uri: "https://cp.tr.entire.vc/connect",
            verification_uri_complete: "https://cp.tr.entire.vc/connect?code=ABCD-2345",
            expires_in: 600,
            interval: 5,
          });
        }

        if (method === "POST" && url === "https://cp.tr.entire.vc/v1/auth/device/poll") {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          expect(body.device_code).toBe(DEVICE_CODE);
          pollStep += 1;
          if (pollStep === 1) {
            return jsonResponse({ status: "authorization_pending", interval: 5 });
          }
          if (pollStep === 2) {
            return jsonResponse({ status: "slow_down", interval: 10 });
          }
          if (pollStep === 3) {
            return jsonResponse({
              status: "approved",
              agent_key: SECRET_A,
              share_keys: { "share-1": SECRET_A, "share-2": SECRET_B },
              user_email: "alice@entire.vc",
              shares: [
                {
                  id: "share-1",
                  name: "Vault One",
                  path: "Vault One",
                  kind: "folder",
                  scopes: ["read", "write"],
                  web_slug: null,
                  web_published: false,
                },
              ],
            });
          }
          if (pollStep === 4) {
            return jsonResponse({ status: "access_denied" });
          }
          return jsonResponse(
            { status: "expired_token", detail: `Expired ${DEVICE_CODE}` },
            410,
          );
        }

        if (method === "DELETE" && url === "https://cp.tr.entire.vc/v1/agent-keys/self") {
          const key = new Headers(init?.headers).get("x-agent-key");
          if (key) revokedKeys.push(key);
          return jsonResponse({ revoked: true }, 200);
        }

        return jsonResponse({}, 404);
      },
    });

    const started = await client.startDeviceAuth();
    expect(started).toEqual({
      deviceCode: DEVICE_CODE,
      userCode: "ABCD-2345",
      verificationUri: "https://cp.tr.entire.vc/connect",
      verificationUriComplete: "https://cp.tr.entire.vc/connect?code=ABCD-2345",
      expiresIn: 600,
      interval: 5,
    });

    expect(await client.pollDeviceAuth(DEVICE_CODE)).toEqual({
      status: "authorization_pending",
      interval: 5,
    });
    expect(await client.pollDeviceAuth(DEVICE_CODE)).toEqual({
      status: "slow_down",
      interval: 10,
    });
    const approved = await client.pollDeviceAuth(DEVICE_CODE);
    expect(approved).toMatchObject({
      status: "approved",
      agentKey: SECRET_A,
      shareKeys: { "share-1": SECRET_A, "share-2": SECRET_B },
      userEmail: "alice@entire.vc",
    });
    expect(await client.pollDeviceAuth(DEVICE_CODE)).toEqual({ status: "access_denied" });
    const expired = await client.pollDeviceAuth(DEVICE_CODE);
    expect(expired.status).toBe("expired_token");
    if (expired.status === "expired_token") {
      expect(expired.detail).not.toContain(DEVICE_CODE);
      expect(expired.detail).toContain("[REDACTED]");
    }

    const revokeRes = await client.revokeAllConfiguredKeys();
    expect(revokeRes).toEqual({ attempted: 2, revoked: 2 });
    expect(revokedKeys.sort()).toEqual([SECRET_A, SECRET_B].sort());
  });
});

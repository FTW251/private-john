const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_CLOUD_BYTES = 8 * 1024 * 1024;
const CLOUD_CHUNK_CHARS = 64 * 1024;
const CLOUD_STORAGE_BATCH = 128;
const CLOUD_AUTH_MAX_FAILURES = 10;
const CLOUD_AUTH_WINDOW_MS = 5 * 60 * 1000;
const HEX_ID_RE = /^[a-f0-9]{24,64}$/;
const SLOT_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

const BASE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Type": "application/json; charset=utf-8",
};

function jsonResp(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: BASE_HEADERS,
  });
}

async function sha256Hex(raw) {
  const bytes = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function cloudChunkKey(version, idx) {
  return version > 0 ? `cloud:v:${version}:chunk:${idx}` : `cloud:chunk:${idx}`;
}

export class RelayDropDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.cloudWriteQueue = Promise.resolve();
    this.activeCloudReaders = new Map();
    this.deferredCleanupVersions = new Map();
    this.cloudAuthFailures = [];
  }

  enqueueCloudMutation(fn) {
    const run = this.cloudWriteQueue.then(fn, fn);
    this.cloudWriteQueue = run.then(
      () => {},
      () => {}
    );
    return run;
  }

  isCloudAuthRateLimited() {
    const now = Date.now();
    this.cloudAuthFailures = this.cloudAuthFailures.filter(
      (ts) => now - ts < CLOUD_AUTH_WINDOW_MS
    );
    return this.cloudAuthFailures.length >= CLOUD_AUTH_MAX_FAILURES;
  }

  recordCloudAuthFailure() {
    const now = Date.now();
    this.cloudAuthFailures = this.cloudAuthFailures.filter(
      (ts) => now - ts < CLOUD_AUTH_WINDOW_MS
    );
    this.cloudAuthFailures.push(now);
  }

  clearCloudAuthFailures() {
    this.cloudAuthFailures = [];
  }

  async deleteVersionChunks(version, chunkCount) {
    if (!Number.isInteger(chunkCount) || chunkCount <= 0) return;
    const keys = [];
    for (let i = 0; i < chunkCount; i += 1) {
      keys.push(cloudChunkKey(version, i));
    }
    for (let offset = 0; offset < keys.length; offset += CLOUD_STORAGE_BATCH) {
      await this.state.storage.delete(keys.slice(offset, offset + CLOUD_STORAGE_BATCH));
    }
  }

  async flushDeferredCleanups() {
    for (const [ver, count] of Array.from(this.deferredCleanupVersions.entries())) {
      if ((this.activeCloudReaders.get(ver) || 0) === 0) {
        this.deferredCleanupVersions.delete(ver);
        try {
          await this.deleteVersionChunks(ver, count);
        } catch {
          // 忽略旧分片清理失败，下次写入继续清理
        }
      }
    }
  }

  scheduleOldVersionCleanup(version, chunkCount) {
    if (!Number.isInteger(chunkCount) || chunkCount <= 0) return;
    if ((this.activeCloudReaders.get(version) || 0) > 0) {
      this.deferredCleanupVersions.set(version, chunkCount);
      return;
    }
    void this.deleteVersionChunks(version, chunkCount).catch(() => {});
  }

  async alarm() {
    const cloudMeta = await this.state.storage.get("cloud:meta");
    if (cloudMeta) {
      return;
    }
    await this.state.storage.deleteAll();
  }

  async verifyCloudToken(request, storedMeta, allowUnbound) {
    if (this.isCloudAuthRateLimited()) {
      return { ok: false, rateLimited: true };
    }
    const token = (request.headers.get("x-sync-token") || "").trim();
    if (token.length < 8 || token.length > 256) {
      this.recordCloudAuthFailure();
      return { ok: false };
    }
    const gotHash = await sha256Hex(token);
    const envToken =
      typeof this.env?.CLOUD_SYNC_TOKEN === "string" ? this.env.CLOUD_SYNC_TOKEN.trim() : "";
    if (envToken) {
      const expectedEnvHash = await sha256Hex(envToken);
      if (!timingSafeEqualHex(gotHash, expectedEnvHash)) {
        this.recordCloudAuthFailure();
        return { ok: false };
      }
      this.clearCloudAuthFailures();
      return { ok: true, tokenHash: gotHash };
    }
    const allowPublicSlots =
      String(this.env?.ALLOW_UNBOUND_SLOTS ?? "true").trim().toLowerCase() !== "false" &&
      String(this.env?.REQUIRE_CLOUD_SYNC_TOKEN ?? "false").trim().toLowerCase() !== "true";
    if (!storedMeta) {
      if (!allowUnbound) {
        return { ok: false, notFound: true };
      }
      if (!allowPublicSlots) {
        return { ok: false, requireEnvToken: true };
      }
      return { ok: true, tokenHash: gotHash };
    }
    if (!timingSafeEqualHex(gotHash, storedMeta.tokenHash)) {
      this.recordCloudAuthFailure();
      return { ok: false };
    }
    this.clearCloudAuthFailures();
    return { ok: true, tokenHash: gotHash };
  }

  async handleCloudRequest(request) {
    const method = request.method;

    if (method === "HEAD") {
      const meta = await this.state.storage.get("cloud:meta");
      if (!meta) {
        const envCheck = await this.verifyCloudToken(request, null, true);
        if (envCheck.rateLimited) {
          return new Response(null, { status: 429, headers: BASE_HEADERS });
        }
        if (envCheck.requireEnvToken) {
          return new Response(null, { status: 503, headers: BASE_HEADERS });
        }
        if (
          !envCheck.ok &&
          typeof this.env?.CLOUD_SYNC_TOKEN === "string" &&
          this.env.CLOUD_SYNC_TOKEN.trim()
        ) {
          return new Response(null, { status: 403, headers: BASE_HEADERS });
        }
        return new Response(null, { status: 404, headers: BASE_HEADERS });
      }
      const auth = await this.verifyCloudToken(request, meta, false);
      if (auth.rateLimited) {
        return new Response(null, { status: 429, headers: BASE_HEADERS });
      }
      if (!auth.ok) {
        return new Response(null, { status: 403, headers: BASE_HEADERS });
      }
      return new Response(null, { status: 200, headers: BASE_HEADERS });
    }

    if (method === "GET") {
      const meta = await this.state.storage.get("cloud:meta");
      if (!meta) {
        return jsonResp(404, { error: "not_found" });
      }
      const auth = await this.verifyCloudToken(request, meta, false);
      if (auth.rateLimited) {
        return jsonResp(429, { error: "rate_limited" });
      }
      if (!auth.ok) {
        return jsonResp(403, { error: "forbidden" });
      }
      const readVersion = Number.isInteger(meta.version) && meta.version > 0 ? meta.version : 0;
      this.activeCloudReaders.set(readVersion, (this.activeCloudReaders.get(readVersion) || 0) + 1);
      try {
        const keys = [];
        for (let i = 0; i < meta.chunkCount; i += 1) {
          keys.push(cloudChunkKey(readVersion, i));
        }
        const parts = new Array(meta.chunkCount);
        for (let offset = 0; offset < keys.length; offset += CLOUD_STORAGE_BATCH) {
          const batchKeys = keys.slice(offset, offset + CLOUD_STORAGE_BATCH);
          const batchMap = await this.state.storage.get(batchKeys);
          for (let j = 0; j < batchKeys.length; j += 1) {
            const chunk = batchMap.get(batchKeys[j]);
            if (typeof chunk !== "string") {
              return jsonResp(500, { error: "corrupted_slot" });
            }
            parts[offset + j] = chunk;
          }
        }
        return new Response(parts.join(""), { status: 200, headers: BASE_HEADERS });
      } finally {
        const nextReaders = (this.activeCloudReaders.get(readVersion) || 1) - 1;
        if (nextReaders <= 0) {
          this.activeCloudReaders.delete(readVersion);
          if (this.deferredCleanupVersions.has(readVersion)) {
            void this.flushDeferredCleanups();
          }
        } else {
          this.activeCloudReaders.set(readVersion, nextReaders);
        }
      }
    }

    if (method === "PUT") {
      const text = await request.text();
      if (!text || text.trim().length === 0) {
        return jsonResp(400, { error: "empty_body" });
      }
      if (new TextEncoder().encode(text).length > MAX_CLOUD_BYTES) {
        return jsonResp(413, { error: "payload_too_large" });
      }
      return this.enqueueCloudMutation(async () => {
        const meta = await this.state.storage.get("cloud:meta");
        const auth = await this.verifyCloudToken(request, meta, true);
        if (auth.rateLimited) {
          return jsonResp(429, { error: "rate_limited" });
        }
        if (auth.requireEnvToken) {
          return jsonResp(503, { error: "cloud_sync_token_required" });
        }
        if (!auth.ok) {
          return jsonResp(403, { error: "forbidden" });
        }

        const prevVersion =
          meta && Number.isInteger(meta.version) && meta.version > 0 ? meta.version : 0;
        const prevCount = meta ? meta.chunkCount : 0;
        const nextVersion = prevVersion + 1;

        const nextChunks = [];
        for (let offset = 0; offset < text.length; offset += CLOUD_CHUNK_CHARS) {
          nextChunks.push(text.slice(offset, offset + CLOUD_CHUNK_CHARS));
        }
        try {
          for (let offset = 0; offset < nextChunks.length; offset += CLOUD_STORAGE_BATCH) {
            const end = Math.min(offset + CLOUD_STORAGE_BATCH, nextChunks.length);
            const batchObj = {};
            for (let i = offset; i < end; i += 1) {
              batchObj[cloudChunkKey(nextVersion, i)] = nextChunks[i];
            }
            await this.state.storage.put(batchObj);
          }
          const updatedAtMs = Date.now();
          await this.state.storage.put("cloud:meta", {
            tokenHash: auth.tokenHash,
            chunkCount: nextChunks.length,
            version: nextVersion,
            updatedAtMs,
          });
          await this.state.storage.deleteAlarm();
          if (meta && prevCount > 0) {
            this.scheduleOldVersionCleanup(prevVersion, prevCount);
          }
          await this.flushDeferredCleanups();
          return jsonResp(200, { ok: true, version: nextVersion, updatedAtMs });
        } catch (err) {
          await this.deleteVersionChunks(nextVersion, nextChunks.length).catch(() => {});
          throw err;
        }
      });
    }

    if (method === "DELETE") {
      return this.enqueueCloudMutation(async () => {
        const meta = await this.state.storage.get("cloud:meta");
        if (!meta) {
          return jsonResp(404, { error: "not_found" });
        }
        const auth = await this.verifyCloudToken(request, meta, false);
        if (auth.rateLimited) {
          return jsonResp(429, { error: "rate_limited" });
        }
        if (!auth.ok) {
          return jsonResp(403, { error: "forbidden" });
        }
        await this.state.storage.deleteAll();
        await this.state.storage.deleteAlarm();
        this.deferredCleanupVersions.clear();
        return jsonResp(200, { deleted: true });
      });
    }

    return jsonResp(405, { error: "method_not_allowed" });
  }

  async fetch(request) {
    const reqUrl = new URL(request.url);
    if (reqUrl.pathname === "/cloud") {
      return this.handleCloudRequest(request);
    }
    const method = request.method;
    if (method === "POST") {
      const existing = await this.state.storage.get("drop");
      if (existing) {
        return jsonResp(409, { error: "already_exists" });
      }
      const payload = await request.json();
      const now = Date.now();
      const expiresAtMs = now + payload.ttlSecs * 1000;
      const drop = {
        nonce: payload.nonce,
        ciphertext: payload.ciphertext,
        tokenHash: payload.tokenHash,
        deleteTokenHash: payload.deleteTokenHash,
        remaining: payload.maxDownloads,
        badAttempts: 0,
        expiresAtMs,
      };
      await this.state.storage.put("drop", drop);
      await this.state.storage.setAlarm(expiresAtMs);
      return jsonResp(201, { ok: true, expiresAtMs });
    }

    if (method === "GET") {
      const drop = await this.state.storage.get("drop");
      if (!drop || Date.now() > drop.expiresAtMs) {
        await this.state.storage.deleteAll();
        await this.state.storage.deleteAlarm();
        return jsonResp(404, { error: "not_found" });
      }
      const token = (request.headers.get("x-relay-token") || "").trim();
      if (!token || token.length > 256) {
        return jsonResp(403, { error: "forbidden" });
      }
      const gotHash = await sha256Hex(token);
      if (!timingSafeEqualHex(gotHash, drop.tokenHash)) {
        drop.badAttempts += 1;
        if (drop.badAttempts >= 5) {
          await this.state.storage.deleteAll();
          await this.state.storage.deleteAlarm();
        } else {
          await this.state.storage.put("drop", drop);
        }
        return jsonResp(403, { error: "forbidden" });
      }
      const remaining = drop.remaining - 1;
      const out = { nonce: drop.nonce, ciphertext: drop.ciphertext };
      if (remaining <= 0) {
        await this.state.storage.deleteAll();
        await this.state.storage.deleteAlarm();
      } else {
        drop.remaining = remaining;
        await this.state.storage.put("drop", drop);
      }
      return jsonResp(200, out);
    }

    if (method === "DELETE") {
      const drop = await this.state.storage.get("drop");
      if (!drop) {
        return jsonResp(404, { error: "not_found" });
      }
      const token = (request.headers.get("x-relay-token") || "").trim();
      if (!token || token.length > 256) {
        return jsonResp(403, { error: "forbidden" });
      }
      const gotHash = await sha256Hex(token);
      if (!timingSafeEqualHex(gotHash, drop.deleteTokenHash)) {
        return jsonResp(403, { error: "forbidden" });
      }
      await this.state.storage.deleteAll();
      await this.state.storage.deleteAlarm();
      return jsonResp(200, { deleted: true });
    }

    return jsonResp(405, { error: "method_not_allowed" });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "GET" && path === "/health") {
      return jsonResp(200, { ok: true });
    }

    if (request.method === "POST" && path === "/v1/drop") {
      const contentLen = Number(request.headers.get("content-length") || "0");
      if (contentLen > MAX_BODY_BYTES) {
        return jsonResp(413, { error: "payload_too_large" });
      }
      const raw = await request.text();
      if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
        return jsonResp(413, { error: "payload_too_large" });
      }
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        return jsonResp(400, { error: "invalid_json" });
      }
      if (
        !data ||
        typeof data.id !== "string" ||
        !HEX_ID_RE.test(data.id) ||
        typeof data.nonce !== "string" ||
        data.nonce.length === 0 ||
        data.nonce.length > 64 ||
        typeof data.ciphertext !== "string" ||
        data.ciphertext.length === 0 ||
        data.ciphertext.length > MAX_BODY_BYTES ||
        typeof data.tokenHash !== "string" ||
        !SHA256_HEX_RE.test(data.tokenHash) ||
        typeof data.deleteTokenHash !== "string" ||
        !SHA256_HEX_RE.test(data.deleteTokenHash)
      ) {
        return jsonResp(400, { error: "invalid_fields" });
      }
      const rawTtl = Number.isFinite(data.ttlSecs) ? Math.trunc(data.ttlSecs) : 180;
      const rawMax = Number.isFinite(data.maxDownloads) ? Math.trunc(data.maxDownloads) : 3;
      const ttlSecs = Math.min(300, Math.max(30, rawTtl));
      const maxDownloads = Math.min(3, Math.max(1, rawMax));
      const stub = env.RELAY_DROPS.get(env.RELAY_DROPS.idFromName(data.id));
      return stub.fetch("https://relay.internal/drop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nonce: data.nonce,
          ciphertext: data.ciphertext,
          tokenHash: data.tokenHash,
          deleteTokenHash: data.deleteTokenHash,
          ttlSecs,
          maxDownloads,
        }),
      });
    }

    if (
      path.startsWith("/v1/cloud/") &&
      (request.method === "HEAD" ||
        request.method === "GET" ||
        request.method === "PUT" ||
        request.method === "DELETE")
    ) {
      const slot = path.slice("/v1/cloud/".length);
      if (!SLOT_ID_RE.test(slot)) {
        return jsonResp(400, { error: "invalid_slot" });
      }
      const token = (request.headers.get("x-sync-token") || "").trim();
      if (token.length < 8 || token.length > 256) {
        return jsonResp(403, { error: "forbidden" });
      }
      const stub = env.RELAY_DROPS.get(env.RELAY_DROPS.idFromName(`cloud:${slot}`));
      const fwdHeaders = { "x-sync-token": token };
      let fwdBody;
      if (request.method === "PUT") {
        const contentLen = Number(request.headers.get("content-length") || "0");
        if (contentLen > MAX_CLOUD_BYTES) {
          return jsonResp(413, { error: "payload_too_large" });
        }
        fwdBody = await request.text();
        if (new TextEncoder().encode(fwdBody).length > MAX_CLOUD_BYTES) {
          return jsonResp(413, { error: "payload_too_large" });
        }
        fwdHeaders["Content-Type"] = "application/json; charset=utf-8";
      }
      return stub.fetch("https://relay.internal/cloud", {
        method: request.method,
        headers: fwdHeaders,
        body: fwdBody,
      });
    }

    if (path.startsWith("/v1/drop/") && (request.method === "GET" || request.method === "DELETE")) {
      const id = path.slice("/v1/drop/".length);
      if (!HEX_ID_RE.test(id)) {
        return jsonResp(400, { error: "invalid_id" });
      }
      const token = (request.headers.get("x-relay-token") || "").trim();
      if (!token || token.length > 256) {
        return jsonResp(403, { error: "forbidden" });
      }
      const stub = env.RELAY_DROPS.get(env.RELAY_DROPS.idFromName(id));
      return stub.fetch("https://relay.internal/drop", {
        method: request.method,
        headers: { "x-relay-token": token },
      });
    }

    return jsonResp(404, { error: "not_found" });
  },
};

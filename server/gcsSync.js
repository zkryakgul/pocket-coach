import fs from 'node:fs';
import path from 'node:path';
import { getGcpAccessToken } from './gcpAuth.js';

const SQLITE_MAGIC = 'SQLite format 3';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function assertValidSqliteBuffer(buffer, minBytes = 100) {
  if (!Buffer.isBuffer(buffer) || buffer.length < minBytes) {
    throw new Error(`Invalid SQLite buffer size (${buffer?.length ?? 0} bytes < ${minBytes}).`);
  }
  const magic = buffer.subarray(0, 15).toString('utf8');
  if (magic !== SQLITE_MAGIC) {
    throw new Error('Invalid SQLite header magic.');
  }
}

/** Someone else wrote the object since we downloaded it (e.g. old + new revision overlap). */
export class GcsConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GcsConflictError';
  }
}

export class GcsSqliteSync {
  constructor({
    bucket,
    objectName = 'fitness.sqlite',
    apiBase = 'https://storage.googleapis.com',
    tokenProvider = getGcpAccessToken,
  }) {
    if (!bucket) throw new Error('GcsSqliteSync requires bucket name');
    this.bucket = bucket;
    this.objectName = objectName;
    this.apiBase = apiBase.replace(/\/+$/, '');
    this.tokenProvider = tokenProvider;
    // Generation of the object our local copy is based on. Uploads are made
    // conditional on it so an instance with an outdated copy can never overwrite
    // newer data. null = unknown (no precondition), '0' = object must not exist yet.
    this.generation = null;
  }

  async getAuthHeaders(extra = {}) {
    const token = await this.tokenProvider();
    if (!token) {
      throw new Error('GCP access token unavailable for GCS SQLite sync.');
    }
    return {
      Authorization: `Bearer ${token}`,
      ...extra,
    };
  }

  async downloadToFile(destPath) {
    const url = `${this.apiBase}/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(this.objectName)}?alt=media`;
    let lastErr = null;

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const headers = await this.getAuthHeaders();
        const res = await fetch(url, { headers });
        if (res.status === 404) {
          this.generation = '0';
          return { found: false, bytes: 0 };
        }
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new Error(`GCS download HTTP ${res.status}: ${text.slice(0, 200)}`);
        }
        const buf = Buffer.from(await res.arrayBuffer());
        assertValidSqliteBuffer(buf, 4096);

        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        const tmpFile = `${destPath}.dl-${process.pid}-${Date.now()}`;
        fs.writeFileSync(tmpFile, buf);
        fs.renameSync(tmpFile, destPath);
        this.generation = res.headers.get('x-goog-generation') || null;
        return { found: true, bytes: buf.length };
      } catch (err) {
        lastErr = err;
        if (attempt < 3) {
          await sleep(250 * attempt);
        }
      }
    }

    // Refuse to silently fall back to an empty DB if GCS download failed transiently!
    throw new Error(
      `Failed to download gs://${this.bucket}/${this.objectName}: ${lastErr?.message || lastErr}`
    );
  }

  async uploadBuffer(buffer) {
    // Hard guard: NEVER upload a 0-byte or corrupted SQLite snapshot to GCS!
    assertValidSqliteBuffer(buffer, 4096);

    let url = `${this.apiBase}/upload/storage/v1/b/${encodeURIComponent(this.bucket)}/o?uploadType=media&name=${encodeURIComponent(this.objectName)}`;
    if (this.generation !== null) {
      url += `&ifGenerationMatch=${encodeURIComponent(this.generation)}`;
    }
    let lastErr = null;

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const headers = await this.getAuthHeaders({
          'Content-Type': 'application/vnd.sqlite3',
          'Content-Length': String(buffer.length),
        });
        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: buffer,
        });
        if (res.status === 412) {
          // Not retryable: our copy is outdated. Caller must reload from GCS.
          throw new GcsConflictError(
            `gs://${this.bucket}/${this.objectName} changed since generation ${this.generation}`
          );
        }
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new Error(`GCS upload HTTP ${res.status}: ${text.slice(0, 200)}`);
        }
        const meta = await res.json().catch(() => ({}));
        if (meta?.generation) this.generation = String(meta.generation);
        return { ok: true, bytes: buffer.length };
      } catch (err) {
        if (err instanceof GcsConflictError) throw err;
        lastErr = err;
        if (attempt < 3) {
          await sleep(250 * attempt);
        }
      }
    }

    throw new Error(
      `Failed to upload gs://${this.bucket}/${this.objectName}: ${lastErr?.message || lastErr}`
    );
  }
}

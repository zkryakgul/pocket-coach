import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const execFileAsync = promisify(execFile);

let cachedToken = { accessToken: null, expiresAtMs: 0 };

export async function getGcpAccessToken() {
  if (cachedToken.accessToken && Date.now() < cachedToken.expiresAtMs - 120_000) {
    return cachedToken.accessToken;
  }

  // 1. GCP Cloud Run / GCE Metadata Server (zero-key serverless auth)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const metaRes = await fetch(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: controller.signal,
      }
    );
    clearTimeout(timer);
    if (metaRes.ok) {
      const data = await metaRes.json();
      cachedToken = {
        accessToken: data.access_token,
        expiresAtMs: Date.now() + (Number(data.expires_in) || 3000) * 1000,
      };
      return cachedToken.accessToken;
    }
  } catch {
    // Not running on GCP metadata network; try local gcloud CLI
  }

  // 2. Local gcloud CLI fallback during local dev
  const candidates = [
    'gcloud',
    path.join(os.homedir(), 'google-cloud-sdk', 'bin', 'gcloud'),
    path.join(os.homedir(), '.local', 'bin', 'gcloud'),
  ];
  for (const bin of candidates) {
    try {
      if (bin !== 'gcloud' && !fs.existsSync(bin)) continue;
      const { stdout } = await execFileAsync(bin, ['auth', 'print-access-token'], {
        timeout: 6000,
      });
      const token = stdout.trim();
      if (token) {
        cachedToken = {
          accessToken: token,
          expiresAtMs: Date.now() + 45 * 60 * 1000,
        };
        return token;
      }
    } catch {
      // try next candidate
    }
  }

  return null;
}

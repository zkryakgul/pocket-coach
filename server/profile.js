import fs from 'node:fs';
import path from 'node:path';
import { resolveProfile } from '../shared/profile.js';

// Loaded once: USER_PROFILE_JSON (Cloud Run secret) or data/profile.json (local,
// gitignored). Falls back to the neutral defaults so the app always starts.
let cached = null;

function readRaw() {
  if (process.env.USER_PROFILE_JSON) return process.env.USER_PROFILE_JSON;
  const file = process.env.USER_PROFILE_FILE || path.resolve('data/profile.json');
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

export function getProfile() {
  if (cached) return cached;
  let partial = null;
  const raw = readRaw();
  if (raw) {
    try {
      partial = JSON.parse(raw);
    } catch {
      console.error('[pocket-coach] user profile is not valid JSON; using defaults');
    }
  }
  cached = resolveProfile(partial);
  return cached;
}

/** Tests only. */
export function resetProfileCache() {
  cached = null;
}

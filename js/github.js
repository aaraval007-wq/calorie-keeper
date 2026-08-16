// GitHub Contents API sync.
//
// The repo is the source of truth across devices; localStorage is the working
// copy. Every write is pull -> merge -> push so two phones editing the same day
// converge instead of clobbering each other.

import {
  state,
  saveDiary,
  saveSync,
  monthPayload,
  profilePayload,
  mergeMonthFile,
  mergeProfileFile,
  knownMonths,
} from "./state.js";

const API = "https://api.github.com";

function cfg() {
  return state.settings.github;
}

export function isConfigured() {
  const g = cfg();
  return Boolean(g.token && g.owner && g.repo);
}

function encodeBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function decodeBase64(b64) {
  const bin = atob(b64.replace(/\s/g, ""));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

async function gh(path, options = {}) {
  const g = cfg();
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${g.token.trim()}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  return res;
}

function repoPath(file) {
  const g = cfg();
  const folder = (g.path || "").replace(/^\/+|\/+$/g, "");
  return folder ? `${folder}/${file}` : file;
}

function contentsUrl(file) {
  const g = cfg();
  return `/repos/${encodeURIComponent(g.owner.trim())}/${encodeURIComponent(g.repo.trim())}/contents/${repoPath(file)}`;
}

async function throwForResponse(res, what) {
  let detail = "";
  try {
    const body = await res.json();
    detail = body?.message || "";
  } catch {
    /* not JSON */
  }
  if (res.status === 401) throw new Error("GitHub rejected the token. Check it in Settings.");
  if (res.status === 403) throw new Error("GitHub denied access. The token needs Contents: Read and write on this repo.");
  if (res.status === 404) throw new Error(`Repo or branch not found (${cfg().owner}/${cfg().repo}).`);
  throw new Error(`GitHub error while ${what}: ${detail || res.status}`);
}

/** Read a JSON file. Returns null when the file doesn't exist yet. */
async function getFile(file) {
  const g = cfg();
  const res = await gh(`${contentsUrl(file)}?ref=${encodeURIComponent(g.branch || "main")}`);
  if (res.status === 404) return null;
  if (!res.ok) await throwForResponse(res, `reading ${file}`);

  const body = await res.json();
  state.sync.shas[file] = body.sha;
  try {
    return JSON.parse(decodeBase64(body.content || ""));
  } catch {
    throw new Error(`${file} in the repo isn't valid JSON. Fix or delete it and sync again.`);
  }
}

/** Write a JSON file, creating it if absent. Retries once on a sha conflict. */
async function putFile(file, payload, message, retry = true) {
  const g = cfg();
  const body = {
    message,
    content: encodeBase64(JSON.stringify(payload, null, 2)),
    branch: g.branch || "main",
  };
  if (state.sync.shas[file]) body.sha = state.sync.shas[file];

  const res = await gh(contentsUrl(file), { method: "PUT", body: JSON.stringify(body) });

  if (res.status === 409 || res.status === 422) {
    if (!retry) throw new Error(`Couldn't write ${file} — it changed on GitHub mid-sync. Try again.`);
    // Someone else wrote first: pull their version, merge, push again.
    delete state.sync.shas[file];
    const remote = await getFile(file);
    if (remote) {
      if (file === "profile.json") mergeProfileFile(remote);
      else mergeMonthFile(remote);
      saveDiary();
    }
    const fresh = file === "profile.json" ? profilePayload() : monthPayload(file.replace(".json", ""));
    return putFile(file, fresh, message, false);
  }

  if (!res.ok) await throwForResponse(res, `writing ${file}`);

  const result = await res.json();
  state.sync.shas[file] = result.content?.sha || null;
  saveSync();
}

/** Month files already in the repo, so a fresh device picks up its history. */
async function listRemoteMonths() {
  const g = cfg();
  const folder = (g.path || "").replace(/^\/+|\/+$/g, "");
  const url = folder
    ? `/repos/${encodeURIComponent(g.owner.trim())}/${encodeURIComponent(g.repo.trim())}/contents/${folder}?ref=${encodeURIComponent(g.branch || "main")}`
    : `/repos/${encodeURIComponent(g.owner.trim())}/${encodeURIComponent(g.repo.trim())}/contents?ref=${encodeURIComponent(g.branch || "main")}`;

  const res = await gh(url);
  if (res.status === 404) return [];
  if (!res.ok) return [];

  const body = await res.json();
  if (!Array.isArray(body)) return [];
  return body
    .filter((f) => f.type === "file" && /^\d{4}-\d{2}\.json$/.test(f.name))
    .map((f) => f.name.replace(".json", ""));
}

/**
 * Full two-way sync. Pull everything, merge, then push whatever is dirty.
 * @param {(msg: string) => void} [onProgress]
 */
export async function syncNow(onProgress = () => {}) {
  if (!isConfigured()) throw new Error("GitHub sync isn't set up yet.");

  onProgress("Reading profile…");
  const remoteProfile = await getFile("profile.json");
  if (remoteProfile) mergeProfileFile(remoteProfile);

  onProgress("Finding diary files…");
  const remoteMonths = await listRemoteMonths();
  const months = [...new Set([...knownMonths(), ...remoteMonths])].sort();

  for (const mk of months) {
    onProgress(`Reading ${mk}…`);
    const remote = await getFile(`${mk}.json`);
    if (remote) mergeMonthFile(remote);
  }
  saveDiary();

  // Anything merged in from another device counts as a local change to write
  // back, so dirty months are pushed with the merged content.
  const dirtyMonths = Object.keys(state.sync.dirty).filter((mk) => state.sync.dirty[mk]);

  for (const mk of dirtyMonths) {
    onProgress(`Saving ${mk}…`);
    await putFile(`${mk}.json`, monthPayload(mk), `Update diary for ${mk}`);
    delete state.sync.dirty[mk];
    saveSync();
  }

  if (state.sync.profileDirty || !remoteProfile) {
    onProgress("Saving profile…");
    await putFile("profile.json", profilePayload(), "Update profile and favourites");
    state.sync.profileDirty = false;
  }

  state.sync.lastSync = new Date().toISOString();
  saveSync();
  saveDiary();
}

export function hasPendingChanges() {
  return state.sync.profileDirty || Object.values(state.sync.dirty).some(Boolean);
}

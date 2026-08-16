// Local state, persistence and merge rules.
//
// Two stores with different lifetimes:
//   settings — device-only. Holds secrets (Claude key, GitHub token) and is
//              never written to the repo.
//   diary    — the synced part: days, profile, targets, favourites.

const LS_SETTINGS = "ck.settings.v1";
const LS_DIARY = "ck.diary.v1";
const LS_SYNC = "ck.sync.v1";

export const MEALS = ["breakfast", "lunch", "dinner", "snack"];

export const MACRO_KEYS = ["kcal", "protein", "carbs", "fat", "fiber", "sugar", "satFat", "sodium"];

function defaultSettings() {
  return {
    apiKey: "",
    model: "claude-opus-5",
    github: { token: "", owner: "", repo: "", branch: "main", path: "data" },
  };
}

function defaultProfile() {
  return {
    updatedAt: new Date(0).toISOString(),
    targetMode: "auto",
    body: { sex: "female", age: null, heightCm: null, weightKg: null, activity: 1.55, goalRate: 0 },
    goalWeightKg: null,
    manualTargets: { kcal: 2000, protein: 130, carbs: 220, fat: 65 },
  };
}

function defaultDiary() {
  return { profile: defaultProfile(), days: {}, favorites: [] };
}

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export const state = {
  settings: defaultSettings(),
  diary: defaultDiary(),
  sync: { lastSync: null, shas: {}, dirty: {}, profileDirty: false },
};

export function loadState() {
  state.settings = { ...defaultSettings(), ...readJSON(LS_SETTINGS, {}) };
  state.settings.github = { ...defaultSettings().github, ...(state.settings.github || {}) };

  const diary = readJSON(LS_DIARY, null) || defaultDiary();
  state.diary = {
    profile: { ...defaultProfile(), ...(diary.profile || {}) },
    days: diary.days || {},
    favorites: Array.isArray(diary.favorites) ? diary.favorites : [],
  };
  state.diary.profile.body = { ...defaultProfile().body, ...(state.diary.profile.body || {}) };
  state.diary.profile.manualTargets = {
    ...defaultProfile().manualTargets,
    ...(state.diary.profile.manualTargets || {}),
  };

  state.sync = { lastSync: null, shas: {}, dirty: {}, profileDirty: false, ...readJSON(LS_SYNC, {}) };
}

export function saveSettings() {
  localStorage.setItem(LS_SETTINGS, JSON.stringify(state.settings));
}

export function saveDiary() {
  localStorage.setItem(LS_DIARY, JSON.stringify(state.diary));
}

export function saveSync() {
  localStorage.setItem(LS_SYNC, JSON.stringify(state.sync));
}

export function wipeLocal() {
  localStorage.removeItem(LS_DIARY);
  localStorage.removeItem(LS_SYNC);
  state.diary = defaultDiary();
  state.sync = { lastSync: null, shas: {}, dirty: {}, profileDirty: false };
}

/* ------------------------------------------------------------------ dates */

export function dateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function monthKey(dk) {
  return dk.slice(0, 7);
}

export function shiftDate(dk, delta) {
  const [y, m, d] = dk.split("-").map(Number);
  const dt = new Date(y, m - 1, d + delta);
  return dateKey(dt);
}

export function parseDateKey(dk) {
  const [y, m, d] = dk.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function formatDateLabel(dk) {
  const today = dateKey();
  if (dk === today) return "Today";
  if (dk === shiftDate(today, -1)) return "Yesterday";
  if (dk === shiftDate(today, 1)) return "Tomorrow";
  const dt = parseDateKey(dk);
  const sameYear = dt.getFullYear() === new Date().getFullYear();
  return dt.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/* ------------------------------------------------------------------- days */

export function getDay(dk) {
  return state.diary.days[dk] || null;
}

export function ensureDay(dk) {
  if (!state.diary.days[dk]) {
    state.diary.days[dk] = { date: dk, entries: [], weight: null, weightUpdatedAt: null };
  }
  return state.diary.days[dk];
}

export function liveEntries(dk) {
  const day = getDay(dk);
  if (!day) return [];
  return day.entries.filter((e) => !e.deleted);
}

export function markDirty(dk) {
  state.sync.dirty[monthKey(dk)] = true;
  saveSync();
}

export function markProfileDirty() {
  state.diary.profile.updatedAt = new Date().toISOString();
  state.sync.profileDirty = true;
  saveSync();
}

export function emptyTotals() {
  const t = {};
  for (const k of MACRO_KEYS) t[k] = 0;
  return t;
}

export function sumTotals(list) {
  const t = emptyTotals();
  for (const item of list) {
    for (const k of MACRO_KEYS) t[k] += Number(item[k]) || 0;
  }
  for (const k of MACRO_KEYS) t[k] = Math.round(t[k] * 10) / 10;
  t.kcal = Math.round(t.kcal);
  return t;
}

export function dayTotals(dk) {
  return sumTotals(liveEntries(dk).map((e) => e.totals));
}

export function addEntry(dk, entry) {
  const day = ensureDay(dk);
  day.entries.push(entry);
  markDirty(dk);
  saveDiary();
}

export function deleteEntry(dk, id) {
  const day = getDay(dk);
  if (!day) return;
  const entry = day.entries.find((e) => e.id === id);
  if (!entry) return;
  entry.deleted = true;
  entry.updatedAt = new Date().toISOString();
  entry.items = [];
  entry.totals = emptyTotals();
  markDirty(dk);
  saveDiary();
}

export function setWeight(dk, kg) {
  const day = ensureDay(dk);
  day.weight = kg;
  day.weightUpdatedAt = new Date().toISOString();
  markDirty(dk);
  saveDiary();
}

export function latestWeight() {
  const keys = Object.keys(state.diary.days).sort().reverse();
  for (const k of keys) {
    const w = state.diary.days[k].weight;
    if (typeof w === "number" && w > 0) return { date: k, kg: w };
  }
  return null;
}

/* -------------------------------------------------------------- favorites */

export function liveFavorites() {
  return state.diary.favorites.filter((f) => !f.deleted).sort((a, b) => (b.useCount || 0) - (a.useCount || 0));
}

export function addFavorite(fav) {
  state.diary.favorites.push(fav);
  markProfileDirty();
  saveDiary();
}

export function deleteFavorite(id) {
  const f = state.diary.favorites.find((x) => x.id === id);
  if (!f) return;
  f.deleted = true;
  f.updatedAt = new Date().toISOString();
  markProfileDirty();
  saveDiary();
}

export function bumpFavorite(id) {
  const f = state.diary.favorites.find((x) => x.id === id);
  if (!f) return;
  f.useCount = (f.useCount || 0) + 1;
  f.updatedAt = new Date().toISOString();
  markProfileDirty();
  saveDiary();
}

/* ------------------------------------------------------------------ merge */

// Union by id, newest updatedAt wins. Tombstones (deleted: true) propagate so a
// delete on one device does not get resurrected by another device's stale copy.
function mergeById(localList, remoteList) {
  const byId = new Map();
  for (const item of localList || []) byId.set(item.id, item);
  for (const item of remoteList || []) {
    const existing = byId.get(item.id);
    if (!existing) {
      byId.set(item.id, item);
      continue;
    }
    const a = existing.updatedAt || existing.ts || "";
    const b = item.updatedAt || item.ts || "";
    if (b > a) byId.set(item.id, item);
  }
  return [...byId.values()];
}

export function mergeDay(local, remote) {
  if (!local) return remote;
  if (!remote) return local;
  const merged = {
    date: local.date || remote.date,
    entries: mergeById(local.entries, remote.entries),
    weight: local.weight,
    weightUpdatedAt: local.weightUpdatedAt,
  };
  const lw = local.weightUpdatedAt || "";
  const rw = remote.weightUpdatedAt || "";
  if (rw > lw) {
    merged.weight = remote.weight;
    merged.weightUpdatedAt = remote.weightUpdatedAt;
  }
  merged.entries.sort((a, b) => (a.ts || "").localeCompare(b.ts || ""));
  return merged;
}

export function mergeMonthFile(remoteFile) {
  if (!remoteFile || !remoteFile.days) return;
  for (const [dk, remoteDay] of Object.entries(remoteFile.days)) {
    state.diary.days[dk] = mergeDay(state.diary.days[dk], remoteDay);
  }
}

export function mergeProfileFile(remoteFile) {
  if (!remoteFile) return;
  if (remoteFile.profile) {
    const localAt = state.diary.profile.updatedAt || "";
    const remoteAt = remoteFile.profile.updatedAt || "";
    if (remoteAt > localAt) {
      state.diary.profile = { ...state.diary.profile, ...remoteFile.profile };
    }
  }
  if (Array.isArray(remoteFile.favorites)) {
    state.diary.favorites = mergeById(state.diary.favorites, remoteFile.favorites);
  }
}

/* --------------------------------------------------------- file shaping */

export function monthPayload(mk) {
  const days = {};
  for (const [dk, day] of Object.entries(state.diary.days)) {
    if (monthKey(dk) === mk) days[dk] = day;
  }
  return { schema: 1, month: mk, updatedAt: new Date().toISOString(), days };
}

export function profilePayload() {
  return {
    schema: 1,
    updatedAt: new Date().toISOString(),
    profile: state.diary.profile,
    favorites: state.diary.favorites,
  };
}

export function knownMonths() {
  const set = new Set(Object.keys(state.diary.days).map(monthKey));
  set.add(monthKey(dateKey()));
  return [...set].sort();
}

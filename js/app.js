// Wiring: owns view state, binds events, drives the renderers.

import {
  state,
  loadState,
  saveSettings,
  saveDiary,
  wipeLocal,
  dateKey,
  shiftDate,
  parseDateKey,
  liveEntries,
  addEntry,
  deleteEntry,
  setWeight,
  sumTotals,
  addFavorite,
  deleteFavorite,
  bumpFavorite,
  liveFavorites,
  markProfileDirty,
  MEALS,
} from "./state.js";
import { estimateMeal, coachInsights, testConnection } from "./claude.js";
import { syncNow, isConfigured } from "./github.js";
import { buildCoachSummary, frequentItemNames } from "./insights.js";
import * as ui from "./ui.js";

const $ = ui.$;
const $$ = ui.$$;

const view = {
  tab: "todayScreen",
  date: dateKey(),
  range: 7,
  draft: null,       // in-progress estimate awaiting save
  photo: null,       // { mediaType, data, url }
  meal: null,
  entryOpen: null,
};

/* ------------------------------------------------------------------- boot */

function init() {
  loadState();
  view.meal = suggestMeal();

  bindTabs();
  bindToday();
  bindLogSheet();
  bindEntryModal();
  bindWeightModal();
  bindInsights();
  bindSettings();

  render();
  registerServiceWorker();

  if (isConfigured()) {
    runSync({ silent: true });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      // Day may have rolled over while the app sat in the background.
      if (view.date !== dateKey() && view.tab === "todayScreen") {
        const wasToday = view.date === shiftDate(dateKey(), -1);
        if (wasToday) view.date = dateKey();
      }
      render();
      if (isConfigured()) runSync({ silent: true });
    }
  });

  window.addEventListener("online", () => {
    if (isConfigured()) runSync({ silent: true });
  });
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  if (location.protocol !== "https:" && location.hostname !== "localhost") return;
  navigator.serviceWorker.register("sw.js").catch(() => {
    /* offline caching is a nicety, not a requirement */
  });
}

function render() {
  if (view.tab === "todayScreen") ui.renderToday(view.date);
  else if (view.tab === "historyScreen") ui.renderHistory();
  else if (view.tab === "insightsScreen") ui.renderInsights(view.range);
  else if (view.tab === "settingsScreen") ui.renderSettings();
}

/* ------------------------------------------------------------------- tabs */

function bindTabs() {
  $("#tabbar").addEventListener("click", (e) => {
    const btn = e.target.closest(".tab");
    if (!btn) return;
    showTab(btn.dataset.tab);
  });
}

function showTab(id) {
  view.tab = id;
  $$(".tab-screen").forEach((s) => s.classList.toggle("hidden", s.id !== id));
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === id));
  render();
}

/* ------------------------------------------------------------------ today */

function bindToday() {
  $("#prevDay").addEventListener("click", () => {
    view.date = shiftDate(view.date, -1);
    ui.renderToday(view.date);
  });

  $("#nextDay").addEventListener("click", () => {
    if (view.date >= dateKey()) return;
    view.date = shiftDate(view.date, 1);
    ui.renderToday(view.date);
  });

  $("#dateLabel").addEventListener("click", () => {
    view.date = dateKey();
    ui.renderToday(view.date);
  });

  $("#mealsList").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-entry]");
    if (!btn) return;
    openEntry(btn.dataset.entry);
  });

  $("#logWeightBtn").addEventListener("click", () => {
    const existing = state.diary.days[view.date]?.weight;
    $("#weightInput").value = typeof existing === "number" && existing > 0 ? existing : "";
    $("#weightModal").classList.remove("hidden");
    setTimeout(() => $("#weightInput").focus(), 50);
  });

  $("#openLogBtn").addEventListener("click", openLogSheet);
}

/* -------------------------------------------------------------- log sheet */

function suggestMeal() {
  const h = new Date().getHours();
  if (h < 10.5) return "breakfast";
  if (h < 15) return "lunch";
  if (h < 21) return "dinner";
  return "snack";
}

function openLogSheet() {
  view.draft = null;
  view.photo = null;
  view.meal = suggestMeal();

  $("#foodInput").value = "";
  $("#photoPreviewWrap").classList.add("hidden");
  $("#photoInput").value = "";
  $("#saveFavCheck").checked = false;
  $("#logTitle").textContent = `Log food · ${ui.esc(dateLabelShort())}`;
  ui.setStatus("#logStatus", "");
  paintMealChips();
  ui.renderFavQuick();

  $("#logInputStage").classList.remove("hidden");
  $("#logResultStage").classList.add("hidden");
  $("#logModal").classList.remove("hidden");
  setTimeout(() => $("#foodInput").focus(), 60);
}

function dateLabelShort() {
  return view.date === dateKey()
    ? "today"
    : parseDateKey(view.date).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function closeLogSheet() {
  $("#logModal").classList.add("hidden");
  if (view.photo?.url) URL.revokeObjectURL(view.photo.url);
  view.photo = null;
  view.draft = null;
}

function paintMealChips() {
  $$("#mealChips .chip").forEach((c) => c.classList.toggle("selected", c.dataset.meal === view.meal));
}

function bindLogSheet() {
  $("#closeLogBtn").addEventListener("click", closeLogSheet);

  $("#logModal").addEventListener("click", (e) => {
    if (e.target.id === "logModal") closeLogSheet();
  });

  $("#mealChips").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    view.meal = chip.dataset.meal;
    paintMealChips();
  });

  $("#photoInput").addEventListener("change", handlePhoto);

  $("#removePhotoBtn").addEventListener("click", () => {
    if (view.photo?.url) URL.revokeObjectURL(view.photo.url);
    view.photo = null;
    $("#photoInput").value = "";
    $("#photoPreviewWrap").classList.add("hidden");
  });

  $("#estimateBtn").addEventListener("click", runEstimate);

  $("#favQuick").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-fav]");
    if (!chip) return;
    logFavorite(chip.dataset.fav);
  });

  $("#backToInputBtn").addEventListener("click", () => {
    $("#logResultStage").classList.add("hidden");
    $("#logInputStage").classList.remove("hidden");
  });

  $("#addItemBtn").addEventListener("click", () => {
    view.draft.items.push({
      name: "Item", quantity: "", kcal: 0, protein: 0, carbs: 0,
      fat: 0, fiber: 0, sugar: 0, satFat: 0, sodium: 0,
    });
    ui.renderResultStage(view.draft);
  });

  $("#resultItems").addEventListener("input", (e) => {
    const input = e.target;
    const field = input.dataset.field;
    if (!field) return;
    const idx = Number(input.closest(".result-item").dataset.idx);
    const item = view.draft?.items[idx];
    if (!item) return;
    item[field] = field === "name" ? input.value : Number(input.value) || 0;
    ui.updateResultTotal(view.draft);
  });

  $("#resultItems").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-remove-item]");
    if (!btn) return;
    view.draft.items.splice(Number(btn.dataset.removeItem), 1);
    if (!view.draft.items.length) {
      $("#logResultStage").classList.add("hidden");
      $("#logInputStage").classList.remove("hidden");
      return;
    }
    ui.renderResultStage(view.draft);
  });

  $("#saveEntryBtn").addEventListener("click", saveDraft);
}

async function handlePhoto(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    ui.setStatus("#logStatus", "Preparing photo…");
    const prepared = await downscaleImage(file);
    if (view.photo?.url) URL.revokeObjectURL(view.photo.url);
    view.photo = prepared;
    $("#photoPreview").src = prepared.url;
    $("#photoPreviewWrap").classList.remove("hidden");
    ui.setStatus("#logStatus", "");
  } catch {
    ui.setStatus("#logStatus", "Couldn't read that image.", "err");
  }
}

/** Shrink to a sane size before upload — full-res photos cost a lot of tokens. */
function downscaleImage(file, maxEdge = 1200) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(objectUrl);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
      resolve({
        mediaType: "image/jpeg",
        data: dataUrl.split(",")[1],
        url: dataUrl,
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("bad image"));
    };
    img.src = objectUrl;
  });
}

async function runEstimate() {
  const text = $("#foodInput").value.trim();
  if (!text && !view.photo) {
    ui.setStatus("#logStatus", "Describe the meal or add a photo first.", "err");
    return;
  }
  if (!state.settings.apiKey.trim()) {
    ui.setStatus("#logStatus", "Add your Claude API key in Settings first.", "err");
    return;
  }

  const btn = $("#estimateBtn");
  btn.disabled = true;
  ui.setStatus("#logStatus", `<span class="spin"></span>Asking Claude…`);

  try {
    const result = await estimateMeal({
      text,
      image: view.photo ? { mediaType: view.photo.mediaType, data: view.photo.data } : null,
      hints: frequentItemNames(),
    });

    view.draft = {
      label: result.label || text.slice(0, 60) || "Meal",
      confidence: result.confidence,
      assumptions: result.assumptions || "",
      text,
      source: view.photo ? "photo" : "text",
      items: result.items.map(normaliseItem),
    };

    ui.setStatus("#logStatus", "");
    ui.renderResultStage(view.draft);
    $("#logInputStage").classList.add("hidden");
    $("#logResultStage").classList.remove("hidden");
  } catch (err) {
    ui.setStatus("#logStatus", ui.esc(err.message), "err");
  } finally {
    btn.disabled = false;
  }
}

function normaliseItem(raw) {
  const num = (v) => Math.max(0, Math.round((Number(v) || 0) * 10) / 10);
  return {
    name: String(raw.name || "Item").trim(),
    quantity: String(raw.quantity || "").trim(),
    kcal: Math.max(0, Math.round(Number(raw.kcal) || 0)),
    protein: num(raw.protein),
    carbs: num(raw.carbs),
    fat: num(raw.fat),
    fiber: num(raw.fiber),
    sugar: num(raw.sugar),
    satFat: num(raw.satFat),
    sodium: Math.max(0, Math.round(Number(raw.sodium) || 0)),
  };
}

function entryTimestamp() {
  // Real time for today; midday for a back-dated entry so ordering stays sane.
  if (view.date === dateKey()) return new Date().toISOString();
  const d = parseDateKey(view.date);
  d.setHours(12, 0, 0, 0);
  return d.toISOString();
}

function saveDraft() {
  if (!view.draft?.items.length) return;
  const items = view.draft.items.map(normaliseItem);
  const now = new Date().toISOString();

  const entry = {
    id: crypto.randomUUID(),
    ts: entryTimestamp(),
    updatedAt: now,
    meal: view.meal,
    source: view.draft.source,
    text: view.draft.text || "",
    label: view.draft.label || items[0].name,
    confidence: view.draft.confidence || null,
    assumptions: view.draft.assumptions || "",
    items,
    totals: sumTotals(items),
  };

  addEntry(view.date, entry);

  if ($("#saveFavCheck").checked) {
    addFavorite({
      id: crypto.randomUUID(),
      name: entry.label,
      items,
      totals: entry.totals,
      createdAt: now,
      updatedAt: now,
      useCount: 0,
    });
  }

  closeLogSheet();
  render();
  ui.toast(`Logged ${entry.totals.kcal} kcal`);
  scheduleSync();
}

function logFavorite(id) {
  const fav = liveFavorites().find((f) => f.id === id);
  if (!fav) return;
  const now = new Date().toISOString();

  addEntry(view.date, {
    id: crypto.randomUUID(),
    ts: entryTimestamp(),
    updatedAt: now,
    meal: view.meal,
    source: "favorite",
    text: "",
    label: fav.name,
    confidence: null,
    assumptions: "",
    items: fav.items.map(normaliseItem),
    totals: sumTotals(fav.items),
  });

  bumpFavorite(id);
  closeLogSheet();
  render();
  ui.toast(`Logged ${fav.name}`);
  scheduleSync();
}

/* ----------------------------------------------------------- entry detail */

function openEntry(id) {
  const entry = liveEntries(view.date).find((e) => e.id === id);
  if (!entry) return;
  view.entryOpen = id;
  ui.renderEntryDetail(entry);
  $("#entryModal").classList.remove("hidden");
}

function bindEntryModal() {
  $("#closeEntryBtn").addEventListener("click", () => $("#entryModal").classList.add("hidden"));
  $("#entryModal").addEventListener("click", (e) => {
    if (e.target.id === "entryModal") $("#entryModal").classList.add("hidden");
  });
  $("#deleteEntryBtn").addEventListener("click", () => {
    if (!view.entryOpen) return;
    deleteEntry(view.date, view.entryOpen);
    view.entryOpen = null;
    $("#entryModal").classList.add("hidden");
    render();
    ui.toast("Entry deleted");
    scheduleSync();
  });
}

/* ----------------------------------------------------------------- weight */

function bindWeightModal() {
  const close = () => $("#weightModal").classList.add("hidden");
  $("#cancelWeightBtn").addEventListener("click", close);
  $("#weightModal").addEventListener("click", (e) => {
    if (e.target.id === "weightModal") close();
  });
  $("#saveWeightBtn").addEventListener("click", () => {
    const kg = Number($("#weightInput").value);
    if (!kg || kg <= 0) return;
    setWeight(view.date, Math.round(kg * 10) / 10);
    close();
    render();
    scheduleSync();
  });
  $("#clearWeightBtn").addEventListener("click", () => {
    setWeight(view.date, null);
    close();
    render();
    scheduleSync();
  });
}

/* --------------------------------------------------------------- insights */

function bindInsights() {
  $("#rangeChips").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    view.range = Number(chip.dataset.range);
    $$("#rangeChips .chip").forEach((c) => c.classList.toggle("selected", c === chip));
    $("#coachOutput").classList.add("hidden");
    ui.renderInsights(view.range);
  });

  $("#coachBtn").addEventListener("click", async () => {
    const btn = $("#coachBtn");
    const out = $("#coachOutput");

    if (!state.settings.apiKey.trim()) {
      out.textContent = "Add your Claude API key in Settings first.";
      out.classList.remove("hidden");
      return;
    }

    const summary = buildCoachSummary(view.range);
    if (!summary.days_logged) {
      out.textContent = "Nothing logged in this window yet — log a few days first.";
      out.classList.remove("hidden");
      return;
    }

    btn.disabled = true;
    btn.textContent = "Thinking…";
    out.classList.add("hidden");
    try {
      out.textContent = await coachInsights(summary);
    } catch (err) {
      out.textContent = err.message;
    } finally {
      out.classList.remove("hidden");
      btn.disabled = false;
      btn.textContent = "Ask Claude for insights";
    }
  });
}

/* --------------------------------------------------------------- settings */

function bindSettings() {
  const p = () => state.diary.profile;

  $("#targetModeChips").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    p().targetMode = chip.dataset.mode;
    markProfileDirty();
    saveDiary();
    ui.renderSettings();
    scheduleSync();
  });

  const bodyFields = [
    ["#setSex", "sex", (v) => v],
    ["#setAge", "age", (v) => Number(v) || null],
    ["#setHeight", "heightCm", (v) => Number(v) || null],
    ["#setWeight", "weightKg", (v) => Number(v) || null],
    ["#setActivity", "activity", (v) => Number(v)],
    ["#setGoal", "goalRate", (v) => Number(v)],
  ];
  for (const [sel, key, parse] of bodyFields) {
    $(sel).addEventListener("change", (e) => {
      p().body[key] = parse(e.target.value);
      markProfileDirty();
      saveDiary();
      ui.renderCalcOut();
      scheduleSync();
    });
  }

  $("#setGoalWeight").addEventListener("change", (e) => {
    p().goalWeightKg = Number(e.target.value) || null;
    markProfileDirty();
    saveDiary();
    scheduleSync();
  });

  const manualFields = [["#setKcal", "kcal"], ["#setProtein", "protein"], ["#setCarbs", "carbs"], ["#setFat", "fat"]];
  for (const [sel, key] of manualFields) {
    $(sel).addEventListener("change", (e) => {
      p().manualTargets[key] = Number(e.target.value) || 0;
      markProfileDirty();
      saveDiary();
      scheduleSync();
    });
  }

  $("#setApiKey").addEventListener("change", (e) => {
    state.settings.apiKey = e.target.value.trim();
    saveSettings();
  });

  $("#setModel").addEventListener("change", (e) => {
    state.settings.model = e.target.value;
    saveSettings();
  });

  const ghFields = [
    ["#setGhToken", "token"], ["#setGhOwner", "owner"],
    ["#setGhRepo", "repo"], ["#setGhBranch", "branch"], ["#setGhPath", "path"],
  ];
  for (const [sel, key] of ghFields) {
    $(sel).addEventListener("change", (e) => {
      state.settings.github[key] = e.target.value.trim();
      saveSettings();
      ui.renderSyncStatus();
    });
  }

  $("#testClaudeBtn").addEventListener("click", async () => {
    state.settings.apiKey = $("#setApiKey").value.trim();
    state.settings.model = $("#setModel").value;
    saveSettings();
    ui.setStatus("#claudeStatus", `<span class="spin"></span>Testing…`);
    try {
      await testConnection();
      ui.setStatus("#claudeStatus", `Connected — ${ui.esc(state.settings.model)} is responding.`, "ok");
    } catch (err) {
      ui.setStatus("#claudeStatus", ui.esc(err.message), "err");
    }
  });

  $("#syncNowBtn").addEventListener("click", () => runSync({ silent: false }));

  $("#favManageList").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-del-fav]");
    if (!btn) return;
    deleteFavorite(btn.dataset.delFav);
    ui.renderSettings();
    scheduleSync();
  });

  $("#exportBtn").addEventListener("click", exportData);

  $("#wipeBtn").addEventListener("click", () => {
    const synced = isConfigured() && state.sync.lastSync;
    const warning = synced
      ? "Erase the diary from this device? Your GitHub copy stays put, and syncing will pull it back."
      : "Erase the diary from this device? There is no GitHub backup configured, so this cannot be undone.";
    if (!confirm(warning)) return;
    wipeLocal();
    render();
    ui.toast("Local data erased");
  });
}

function exportData() {
  const payload = {
    exportedAt: new Date().toISOString(),
    profile: state.diary.profile,
    favorites: state.diary.favorites,
    days: state.diary.days,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `calorie-keeper-${dateKey()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ------------------------------------------------------------------- sync */

let syncTimer = null;
let syncing = false;

function scheduleSync() {
  if (!isConfigured()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => runSync({ silent: true }), 4000);
}

async function runSync({ silent }) {
  if (syncing) return;
  if (!isConfigured()) {
    if (!silent) ui.setStatus("#syncStatus", "Fill in the token, owner and repo first.", "err");
    return;
  }
  if (!navigator.onLine) {
    if (!silent) ui.setStatus("#syncStatus", "Offline — changes are saved locally and will sync later.", "err");
    return;
  }

  syncing = true;
  try {
    await syncNow((msg) => {
      if (!silent) ui.setStatus("#syncStatus", `<span class="spin"></span>${ui.esc(msg)}`);
    });
    if (!silent) ui.toast("Synced to GitHub");
    render();
  } catch (err) {
    if (!silent) ui.setStatus("#syncStatus", ui.esc(err.message), "err");
    else console.warn("Background sync failed:", err.message);
  } finally {
    syncing = false;
    if (view.tab === "settingsScreen") ui.renderSyncStatus();
  }
}

init();

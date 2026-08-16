// DOM rendering. Pure view layer — reads state, writes HTML, raises no events.
// All interaction is wired by app.js via delegated listeners on data-* hooks.

import {
  state,
  MEALS,
  dateKey,
  formatDateLabel,
  parseDateKey,
  liveEntries,
  dayTotals,
  liveFavorites,
} from "./state.js";
import { currentTargets, computeAutoTargets } from "./targets.js";
import { computeStats, topFoods } from "./insights.js";
import { hasPendingChanges, isConfigured } from "./github.js";

export const $ = (sel) => document.querySelector(sel);
export const $$ = (sel) => [...document.querySelectorAll(sel)];

const MEAL_LABEL = {
  breakfast: "Breakfast",
  lunch: "Lunch",
  dinner: "Dinner",
  snack: "Snacks",
};

export function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

const kcal = (n) => Math.round(Number(n) || 0).toLocaleString();
const grams = (n) => {
  const v = Number(n) || 0;
  return v >= 10 ? Math.round(v) : Math.round(v * 10) / 10;
};

let toastTimer = null;
export function toast(msg, ms = 2600) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), ms);
}

export function setStatus(sel, msg, kind = "") {
  const el = $(sel);
  if (!el) return;
  el.className = `status-line ${kind}`;
  el.innerHTML = msg;
}

/* ------------------------------------------------------------------ today */

export function renderToday(viewDate) {
  $("#dateLabel").textContent = formatDateLabel(viewDate);
  $("#nextDay").disabled = viewDate >= dateKey();

  const totals = dayTotals(viewDate);
  const targets = currentTargets();
  renderRing(totals, targets);
  renderMacros(totals, targets);
  renderMeals(viewDate);

  const w = state.diary.days[viewDate]?.weight;
  $("#weightValue").textContent = typeof w === "number" && w > 0 ? `${grams(w)} kg` : "—";
}

function renderRing(totals, targets) {
  const r = 86;
  const circumference = 2 * Math.PI * r;
  const pct = targets.kcal > 0 ? Math.min(totals.kcal / targets.kcal, 1) : 0;
  const fill = $("#ringFill");
  fill.style.strokeDasharray = String(circumference);
  fill.style.strokeDashoffset = String(circumference * (1 - pct));

  const over = targets.kcal > 0 && totals.kcal > targets.kcal;
  fill.classList.toggle("over", over);

  $("#ringValue").textContent = kcal(totals.kcal);

  const sub = $("#ringSub");
  if (targets.kcal <= 0) {
    sub.textContent = "no target set";
    sub.classList.remove("over");
  } else if (over) {
    sub.textContent = `${kcal(totals.kcal - targets.kcal)} over your ${kcal(targets.kcal)} target`;
    sub.classList.add("over");
  } else {
    sub.textContent = `${kcal(targets.kcal - totals.kcal)} left of ${kcal(targets.kcal)}`;
    sub.classList.remove("over");
  }
}

function renderMacros(totals, targets) {
  const defs = [
    { cls: "p", name: "Protein", have: totals.protein, want: targets.protein },
    { cls: "c", name: "Carbs", have: totals.carbs, want: targets.carbs },
    { cls: "f", name: "Fat", have: totals.fat, want: targets.fat },
  ];
  $("#macroRow").innerHTML = defs
    .map((m) => {
      const pct = m.want > 0 ? Math.min((m.have / m.want) * 100, 100) : 0;
      const label = m.want > 0 ? `${grams(m.have)}/${grams(m.want)}g` : `${grams(m.have)}g`;
      return `
        <div class="macro ${m.cls}">
          <div class="macro-head"><span class="macro-name">${m.name}</span><span class="macro-num">${label}</span></div>
          <div class="macro-track"><div class="macro-fill" style="width:${pct}%"></div></div>
        </div>`;
    })
    .join("");
}

function renderMeals(viewDate) {
  const entries = liveEntries(viewDate);
  const host = $("#mealsList");

  if (!entries.length) {
    host.innerHTML = `<div class="empty-state">Nothing logged yet.<br />Tap <strong>Log food</strong> and describe what you ate.</div>`;
    return;
  }

  host.innerHTML = MEALS.map((meal) => {
    const list = entries
      .filter((e) => (MEALS.includes(e.meal) ? e.meal : "snack") === meal)
      .sort((a, b) => (a.ts || "").localeCompare(b.ts || ""));
    if (!list.length) return "";

    const mealKcal = list.reduce((sum, e) => sum + (Number(e.totals?.kcal) || 0), 0);
    const rows = list
      .map((e) => {
        const t = e.totals || {};
        const time = e.ts
          ? new Date(e.ts).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
          : "";
        const sub = `${time} · P ${grams(t.protein)} · C ${grams(t.carbs)} · F ${grams(t.fat)}`;
        return `
          <button class="entry" data-entry="${esc(e.id)}">
            <span class="entry-info">
              <span class="entry-name">${esc(e.label || e.text || "Entry")}</span>
              <span class="entry-sub">${esc(sub)}</span>
            </span>
            <span class="entry-kcal">${kcal(t.kcal)}</span>
          </button>`;
      })
      .join("");

    return `
      <div class="meal-section">
        <div class="meal-head">
          <span class="meal-name">${MEAL_LABEL[meal]}</span>
          <span class="meal-kcal">${kcal(mealKcal)} kcal</span>
        </div>
        ${rows}
      </div>`;
  }).join("");
}

/* ---------------------------------------------------------------- history */

export function renderHistory() {
  const targets = currentTargets();
  const dates = Object.keys(state.diary.days)
    .filter((dk) => liveEntries(dk).length > 0)
    .sort()
    .reverse();

  const host = $("#historyList");
  if (!dates.length) {
    host.innerHTML = `<div class="empty-state">No days logged yet.</div>`;
    return;
  }

  host.innerHTML = dates
    .map((dk) => {
      const totals = dayTotals(dk);
      const count = liveEntries(dk).length;
      const pct = targets.kcal > 0 ? Math.min((totals.kcal / targets.kcal) * 100, 100) : 0;
      const over = targets.kcal > 0 && totals.kcal > targets.kcal;
      const weight = state.diary.days[dk]?.weight;
      const meta = [
        `${count} ${count === 1 ? "entry" : "entries"}`,
        `P ${grams(totals.protein)}g`,
        typeof weight === "number" && weight > 0 ? `${grams(weight)} kg` : null,
      ]
        .filter(Boolean)
        .join(" · ");

      return `
        <button class="day-row" data-day="${dk}">
          <span class="day-main">
            <span class="day-date">${esc(fullDate(dk))}</span>
            <span class="day-meta">${esc(meta)}</span>
            <span class="day-bar-track"><span class="day-bar-fill${over ? " over" : ""}" style="width:${pct}%"></span></span>
          </span>
          <span class="day-kcal">${kcal(totals.kcal)}</span>
        </button>`;
    })
    .join("");
}

function fullDate(dk) {
  const label = formatDateLabel(dk);
  if (label === "Today" || label === "Yesterday") return label;
  return parseDateKey(dk).toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: parseDateKey(dk).getFullYear() === new Date().getFullYear() ? undefined : "numeric",
  });
}

/* --------------------------------------------------------------- insights */

export function renderInsights(range) {
  const stats = computeStats(range);
  $("#coachRange").textContent = String(range);

  const target = stats.targets.kcal;
  const cards = [
    {
      label: "Avg calories",
      value: stats.loggedDays ? kcal(stats.avgKcal) : "—",
      sub: target > 0 && stats.loggedDays ? `${stats.avgKcal - target >= 0 ? "+" : ""}${kcal(stats.avgKcal - target)} vs target` : "no target",
    },
    {
      label: "Avg protein",
      value: stats.loggedDays ? `${grams(stats.avgProtein)}g` : "—",
      sub: stats.targets.protein > 0 ? `target ${grams(stats.targets.protein)}g` : "no target",
    },
    {
      label: "On target",
      value: target > 0 ? `${stats.onTarget}/${stats.loggedDays}` : "—",
      sub: "days within 10%",
    },
    {
      label: "Logging streak",
      value: `${stats.streak}`,
      sub: stats.streak === 1 ? "day" : "days in a row",
    },
  ];

  $("#statGrid").innerHTML = cards
    .map(
      (c) => `
      <div class="stat">
        <div class="stat-label">${esc(c.label)}</div>
        <div class="stat-value">${c.value}</div>
        <div class="stat-sub">${esc(c.sub)}</div>
      </div>`
    )
    .join("");

  $("#kcalChart").innerHTML = kcalChart(stats);
  $("#macroSplit").innerHTML = macroSplitRows(stats);
  $("#weightChart").innerHTML = weightChart(stats);
  $("#weightPanel").classList.toggle("hidden", stats.weights.length < 2);

  const foods = topFoods(range);
  $("#topFoods").innerHTML = foods.length
    ? foods
        .map(
          (f) =>
            `<div class="top-food"><span>${esc(f.name)}</span><span>${f.count}× · ~${kcal(f.avgKcal)} kcal</span></div>`
        )
        .join("")
    : `<div class="chart"><div class="empty">Nothing logged in this window.</div></div>`;
}

function kcalChart(stats) {
  const days = stats.series;
  if (!stats.loggedDays) return `<div class="empty">Nothing logged in this window.</div>`;

  const W = 320;
  const H = 110;
  const max = Math.max(stats.targets.kcal || 0, ...days.map((d) => d.kcal), 1) * 1.12;
  const step = W / days.length;
  const barW = Math.max(1.5, Math.min(step * 0.68, 14));

  const bars = days
    .map((d, i) => {
      if (!d.logged) return "";
      const h = (d.kcal / max) * H;
      const x = i * step + (step - barW) / 2;
      const over = stats.targets.kcal > 0 && d.kcal > stats.targets.kcal;
      const color = over ? "var(--danger)" : "var(--accent)";
      return `<rect x="${x.toFixed(1)}" y="${(H - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(h, 1.5).toFixed(1)}" rx="${Math.min(barW / 2, 3)}" fill="${color}" />`;
    })
    .join("");

  let targetLine = "";
  if (stats.targets.kcal > 0) {
    const y = H - (stats.targets.kcal / max) * H;
    targetLine = `
      <line x1="0" y1="${y.toFixed(1)}" x2="${W}" y2="${y.toFixed(1)}" stroke="var(--muted)" stroke-width="1" stroke-dasharray="3 3" opacity="0.7" />
      <text x="${W}" y="${(y - 4).toFixed(1)}" text-anchor="end" font-size="9" fill="var(--muted)">${kcal(stats.targets.kcal)}</text>`;
  }

  return `<svg viewBox="0 0 ${W} ${H + 14}" role="img" aria-label="Daily calories">${bars}${targetLine}</svg>`;
}

function macroSplitRows(stats) {
  if (!stats.loggedDays) return `<div class="chart"><div class="empty">Nothing logged in this window.</div></div>`;
  const rows = [
    { name: "Protein", pct: stats.macroSplit.protein, g: stats.avgProtein, color: "var(--protein)" },
    { name: "Carbs", pct: stats.macroSplit.carbs, g: stats.avgCarbs, color: "var(--carbs)" },
    { name: "Fat", pct: stats.macroSplit.fat, g: stats.avgFat, color: "var(--fat)" },
  ];
  const bar = rows
    .map((r) => `<div style="width:${r.pct}%;background:${r.color}"></div>`)
    .join("");
  return `
    <div style="display:flex;height:10px;border-radius:5px;overflow:hidden;margin-bottom:12px;background:var(--border)">${bar}</div>
    ${rows
      .map(
        (r) => `
      <div class="split-row">
        <span class="split-swatch" style="background:${r.color}"></span>
        <span class="split-name">${r.name}</span>
        <span class="split-val">${r.pct}% · ${grams(r.g)}g/day</span>
      </div>`
      )
      .join("")}`;
}

function weightChart(stats) {
  const pts = stats.weights;
  if (pts.length < 2) return `<div class="empty">Log weight on at least two days to see a trend.</div>`;

  const W = 320;
  const H = 90;
  const values = pts.map((p) => p.weight);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = (max - min) * 0.25 || 0.5;
  const lo = min - pad;
  const hi = max + pad;

  const xFor = (i) => (pts.length === 1 ? W / 2 : (i / (pts.length - 1)) * W);
  const yFor = (v) => H - ((v - lo) / (hi - lo)) * H;

  const line = pts.map((p, i) => `${xFor(i).toFixed(1)},${yFor(p.weight).toFixed(1)}`).join(" ");
  const dots = pts
    .map((p, i) => `<circle cx="${xFor(i).toFixed(1)}" cy="${yFor(p.weight).toFixed(1)}" r="2.6" fill="var(--accent)" />`)
    .join("");

  const change = stats.weightChange;
  const changeLabel =
    change === null ? "" : `${change > 0 ? "+" : ""}${change} kg over this window`;

  return `
    <svg viewBox="0 0 ${W} ${H + 6}" role="img" aria-label="Weight trend">
      <polyline points="${line}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
      ${dots}
    </svg>
    <div class="stat-sub" style="margin-top:8px">${esc(changeLabel)} · now ${grams(values[values.length - 1])} kg</div>`;
}

/* --------------------------------------------------------------- settings */

export function renderSettings() {
  const s = state.settings;
  const p = state.diary.profile;

  $("#setApiKey").value = s.apiKey || "";
  $("#setModel").value = s.model || "claude-opus-5";
  $("#setGhToken").value = s.github.token || "";
  $("#setGhOwner").value = s.github.owner || "";
  $("#setGhRepo").value = s.github.repo || "";
  $("#setGhBranch").value = s.github.branch || "main";
  $("#setGhPath").value = s.github.path ?? "data";

  $$("#targetModeChips .chip").forEach((c) =>
    c.classList.toggle("selected", c.dataset.mode === p.targetMode)
  );
  $("#autoTargetFields").classList.toggle("hidden", p.targetMode !== "auto");
  $("#manualTargetFields").classList.toggle("hidden", p.targetMode !== "manual");

  const b = p.body || {};
  $("#setSex").value = b.sex || "female";
  $("#setAge").value = b.age ?? "";
  $("#setHeight").value = b.heightCm ?? "";
  $("#setWeight").value = b.weightKg ?? "";
  $("#setActivity").value = String(b.activity ?? 1.55);
  $("#setGoal").value = String(b.goalRate ?? 0);
  $("#setGoalWeight").value = p.goalWeightKg ?? "";

  const m = p.manualTargets || {};
  $("#setKcal").value = m.kcal ?? "";
  $("#setProtein").value = m.protein ?? "";
  $("#setCarbs").value = m.carbs ?? "";
  $("#setFat").value = m.fat ?? "";

  renderCalcOut();
  renderFavManage();
  renderSyncStatus();
}

export function renderCalcOut() {
  const auto = computeAutoTargets(state.diary.profile);
  const host = $("#calcOut");
  if (!auto) {
    host.textContent = "Fill in age, height and weight to calculate a target.";
    return;
  }
  host.innerHTML = `
    Resting burn ~<strong>${kcal(auto.bmr)}</strong> kcal · with activity ~<strong>${kcal(auto.tdee)}</strong> kcal.<br />
    Daily target <strong>${kcal(auto.kcal)}</strong> kcal — ${grams(auto.protein)}g protein, ${grams(auto.carbs)}g carbs, ${grams(auto.fat)}g fat.
    ${auto.floored ? `<br /><span style="color:var(--danger)">Raised to a ${kcal(auto.kcal)} kcal floor — your goal rate would put it lower than is sensible.</span>` : ""}`;
}

function renderFavManage() {
  const favs = liveFavorites();
  const host = $("#favManageList");
  if (!favs.length) {
    host.innerHTML = `<p class="panel-note" style="margin:0">No favourites yet. Tick "save as a favourite" when you log something you eat often.</p>`;
    return;
  }
  host.innerHTML = favs
    .map(
      (f) => `
      <div class="fav-manage-row">
        <span>${esc(f.name)} · ${kcal(f.totals?.kcal)} kcal</span>
        <button class="text-btn danger" data-del-fav="${esc(f.id)}">Remove</button>
      </div>`
    )
    .join("");
}

export function renderSyncStatus() {
  if (!isConfigured()) {
    setStatus("#syncStatus", "Not set up — the diary lives on this device only.");
    return;
  }
  const last = state.sync.lastSync
    ? new Date(state.sync.lastSync).toLocaleString(undefined, {
        day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
      })
    : "never";
  const pending = hasPendingChanges() ? " · unsaved changes pending" : "";
  setStatus("#syncStatus", `Last synced: ${esc(last)}${pending}`);
}

/* -------------------------------------------------------------- log sheet */

export function renderFavQuick() {
  const favs = liveFavorites().slice(0, 8);
  $("#favQuick").innerHTML = favs.length
    ? favs
        .map(
          (f) =>
            `<button class="fav-chip" data-fav="${esc(f.id)}">${esc(f.name)}<span class="fav-kcal">${kcal(f.totals?.kcal)}</span></button>`
        )
        .join("")
    : "";
}

/** Recalculates just the header line, so editing a field doesn't lose focus. */
export function updateResultTotal(draft) {
  const sum = (key) => draft.items.reduce((acc, i) => acc + (Number(i[key]) || 0), 0);
  $("#resultTotal").innerHTML =
    `${kcal(sum("kcal"))}<small>kcal · P ${grams(sum("protein"))} · C ${grams(sum("carbs"))} · F ${grams(sum("fat"))}</small>`;
}

export function renderResultStage(draft) {
  updateResultTotal(draft);

  const conf = draft.confidence ? `Confidence: ${draft.confidence}. ` : "";
  $("#resultAssumptions").textContent = draft.assumptions
    ? `${conf}${draft.assumptions}`
    : `${conf}Tap any number to correct it before saving.`;

  $("#resultItems").innerHTML = draft.items
    .map(
      (item, idx) => `
      <div class="result-item" data-idx="${idx}">
        <div class="ri-top">
          <input type="text" value="${esc(item.name)}" data-field="name" aria-label="Food name" />
          <button class="ri-del" data-remove-item="${idx}" aria-label="Remove item">✕</button>
        </div>
        <div class="ri-grid">
          ${cell("kcal", "kcal", item.kcal)}
          ${cell("protein", "P g", item.protein)}
          ${cell("carbs", "C g", item.carbs)}
          ${cell("fat", "F g", item.fat)}
        </div>
      </div>`
    )
    .join("");
}

function cell(field, label, value) {
  return `
    <div class="ri-cell">
      <label>${label}</label>
      <input type="number" inputmode="decimal" step="0.1" min="0" value="${Number(value) || 0}" data-field="${field}" />
    </div>`;
}

/* ----------------------------------------------------------- entry detail */

export function renderEntryDetail(entry) {
  $("#entryTitle").textContent = entry.label || "Entry";
  const t = entry.totals || {};

  const items = (entry.items || [])
    .map(
      (i) =>
        `<div class="edi"><span>${esc(i.name)}${i.quantity ? ` — ${esc(i.quantity)}` : ""}</span><span>${kcal(i.kcal)} kcal</span></div>`
    )
    .join("");

  const detail = [
    `Protein ${grams(t.protein)}g`,
    `Carbs ${grams(t.carbs)}g`,
    `Fat ${grams(t.fat)}g`,
    `Fibre ${grams(t.fiber)}g`,
    `Sugar ${grams(t.sugar)}g`,
    `Sat fat ${grams(t.satFat)}g`,
    `Sodium ${Math.round(Number(t.sodium) || 0)}mg`,
  ].join(" · ");

  $("#entryBody").innerHTML = `
    <div class="result-total">${kcal(t.kcal)}<small>kcal</small></div>
    <div class="entry-macro-line">${esc(detail)}</div>
    <div class="entry-detail-items">${items}</div>
    ${entry.assumptions ? `<div class="assumptions">${esc(entry.assumptions)}</div>` : ""}
    ${entry.text ? `<div class="assumptions">You wrote: “${esc(entry.text)}”</div>` : ""}`;
}

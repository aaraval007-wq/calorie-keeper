// Aggregate statistics over the diary. Pure computation — no DOM.

import { state, dateKey, shiftDate, liveEntries, dayTotals, parseDateKey } from "./state.js";
import { currentTargets } from "./targets.js";

/** Dates from oldest to newest covering the last `days` days, ending today. */
export function rangeDates(days) {
  const out = [];
  let d = dateKey();
  for (let i = 0; i < days; i++) {
    out.push(d);
    d = shiftDate(d, -1);
  }
  return out.reverse();
}

export function daySeries(days) {
  const targets = currentTargets();
  return rangeDates(days).map((dk) => {
    const entries = liveEntries(dk);
    const totals = dayTotals(dk);
    return {
      date: dk,
      logged: entries.length > 0,
      entryCount: entries.length,
      kcal: totals.kcal,
      protein: totals.protein,
      carbs: totals.carbs,
      fat: totals.fat,
      fiber: totals.fiber,
      target: targets.kcal,
      weight: state.diary.days[dk]?.weight ?? null,
    };
  });
}

function mean(nums) {
  if (!nums.length) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

export function computeStats(days) {
  const series = daySeries(days);
  const logged = series.filter((d) => d.logged);
  const targets = currentTargets();

  const avgKcal = Math.round(mean(logged.map((d) => d.kcal)));
  const avgProtein = Math.round(mean(logged.map((d) => d.protein)));
  const avgCarbs = Math.round(mean(logged.map((d) => d.carbs)));
  const avgFat = Math.round(mean(logged.map((d) => d.fat)));
  const avgFiber = Math.round(mean(logged.map((d) => d.fiber)));

  // "On target" = within 10% of the calorie goal, which is about as tight as
  // estimated entries can meaningfully support.
  let onTarget = 0;
  if (targets.kcal > 0) {
    const band = targets.kcal * 0.1;
    onTarget = logged.filter((d) => Math.abs(d.kcal - targets.kcal) <= band).length;
  }

  // Consecutive logged days ending today (or yesterday, if today is still empty).
  let streak = 0;
  const todayKey = dateKey();
  let cursor = liveEntries(todayKey).length ? todayKey : shiftDate(todayKey, -1);
  while (liveEntries(cursor).length > 0) {
    streak++;
    cursor = shiftDate(cursor, -1);
  }

  const weights = series.filter((d) => typeof d.weight === "number" && d.weight > 0);
  let weightChange = null;
  if (weights.length >= 2) {
    weightChange = Math.round((weights[weights.length - 1].weight - weights[0].weight) * 10) / 10;
  }

  const macroKcal = {
    protein: avgProtein * 4,
    carbs: avgCarbs * 4,
    fat: avgFat * 9,
  };
  const macroTotal = macroKcal.protein + macroKcal.carbs + macroKcal.fat || 1;
  const macroSplit = {
    protein: Math.round((macroKcal.protein / macroTotal) * 100),
    carbs: Math.round((macroKcal.carbs / macroTotal) * 100),
    fat: Math.round((macroKcal.fat / macroTotal) * 100),
  };

  return {
    series,
    loggedDays: logged.length,
    totalDays: days,
    avgKcal,
    avgProtein,
    avgCarbs,
    avgFat,
    avgFiber,
    onTarget,
    streak,
    weights,
    weightChange,
    macroSplit,
    targets,
  };
}

/** Most frequently logged item names in the window. */
export function topFoods(days, limit = 6) {
  const counts = new Map();
  for (const dk of rangeDates(days)) {
    for (const entry of liveEntries(dk)) {
      for (const item of entry.items || []) {
        const key = (item.name || "").trim().toLowerCase();
        if (!key) continue;
        const prev = counts.get(key) || { name: item.name.trim(), count: 0, kcal: 0 };
        prev.count += 1;
        prev.kcal += Number(item.kcal) || 0;
        counts.set(key, prev);
      }
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((f) => ({ ...f, avgKcal: Math.round(f.kcal / f.count) }));
}

/** Names to feed back to Claude so repeat meals stay consistently labelled. */
export function frequentItemNames(limit = 12) {
  return topFoods(60, limit).map((f) => f.name);
}

/** Compact, identifier-free summary for the coach prompt. */
export function buildCoachSummary(days) {
  const stats = computeStats(days);
  const t = stats.targets;

  return {
    window_days: days,
    days_logged: stats.loggedDays,
    targets: t.kcal > 0 ? { kcal: t.kcal, protein_g: t.protein, carbs_g: t.carbs, fat_g: t.fat } : null,
    averages: {
      kcal: stats.avgKcal,
      protein_g: stats.avgProtein,
      carbs_g: stats.avgCarbs,
      fat_g: stats.avgFat,
      fiber_g: stats.avgFiber,
    },
    days_within_10pct_of_calorie_target: stats.onTarget,
    current_logging_streak_days: stats.streak,
    daily: stats.series
      .filter((d) => d.logged)
      .map((d) => ({
        weekday: parseDateKey(d.date).toLocaleDateString("en-GB", { weekday: "short" }),
        kcal: d.kcal,
        protein_g: Math.round(d.protein),
        carbs_g: Math.round(d.carbs),
        fat_g: Math.round(d.fat),
        entries: d.entryCount,
      })),
    weight_kg: stats.weights.map((w) => ({ day_index: stats.series.indexOf(w), kg: w.weight })),
    weight_change_kg: stats.weightChange,
    most_logged_foods: topFoods(days, 8).map((f) => ({
      food: f.name,
      times: f.count,
      avg_kcal: f.avgKcal,
    })),
    meal_split: mealSplit(days),
  };
}

function mealSplit(days) {
  const totals = { breakfast: 0, lunch: 0, dinner: 0, snack: 0 };
  const counts = { breakfast: 0, lunch: 0, dinner: 0, snack: 0 };
  for (const dk of rangeDates(days)) {
    for (const entry of liveEntries(dk)) {
      const m = totals[entry.meal] !== undefined ? entry.meal : "snack";
      totals[m] += Number(entry.totals?.kcal) || 0;
      counts[m] += 1;
    }
  }
  const out = {};
  for (const m of Object.keys(totals)) {
    out[m] = { total_kcal: Math.round(totals[m]), entries: counts[m] };
  }
  return out;
}

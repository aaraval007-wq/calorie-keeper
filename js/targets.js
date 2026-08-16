// Daily target calculation: Mifflin-St Jeor BMR -> TDEE -> goal adjustment.
// Rough estimates for a personal diary, not clinical guidance.

import { state, latestWeight } from "./state.js";

// ~7700 kcal per kg of body mass, spread over a week.
const KCAL_PER_KG = 7700;

// Conservative floors so an aggressive goal can't produce a silly target.
const FLOOR = { female: 1200, male: 1500 };

export function bmr({ sex, age, heightCm, weightKg }) {
  if (!age || !heightCm || !weightKg) return null;
  const base = 10 * weightKg + 6.25 * heightCm - 5 * age;
  return sex === "male" ? base + 5 : base - 161;
}

export function computeAutoTargets(profile) {
  const body = profile.body || {};
  const live = latestWeight();
  const weightKg = body.weightKg || (live ? live.kg : null);
  const b = bmr({ ...body, weightKg });
  if (!b) return null;

  const tdee = b * (Number(body.activity) || 1.55);
  const rate = Number(body.goalRate) || 0; // kg per week, +gain / -loss
  const adjust = (rate * KCAL_PER_KG) / 7;
  let kcal = Math.round(tdee + adjust);

  const floor = FLOOR[body.sex] || FLOOR.female;
  const floored = kcal < floor;
  if (floored) kcal = floor;

  // Protein anchored to body mass; fat at 27% of calories; carbs take the rest.
  const protein = Math.round(Math.min(2.2, 1.8) * weightKg);
  const fat = Math.round((kcal * 0.27) / 9);
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));

  return {
    kcal,
    protein,
    carbs,
    fat,
    bmr: Math.round(b),
    tdee: Math.round(tdee),
    weightKg,
    floored,
  };
}

export function currentTargets() {
  const p = state.diary.profile;
  if (p.targetMode === "manual") {
    const m = p.manualTargets || {};
    return {
      kcal: Number(m.kcal) || 0,
      protein: Number(m.protein) || 0,
      carbs: Number(m.carbs) || 0,
      fat: Number(m.fat) || 0,
      source: "manual",
    };
  }
  const auto = computeAutoTargets(p);
  if (!auto) return { kcal: 0, protein: 0, carbs: 0, fat: 0, source: "unset" };
  return { ...auto, source: "auto" };
}

export function hasTargets() {
  return currentTargets().kcal > 0;
}

// Anthropic Messages API client, called straight from the browser.
//
// The key never leaves the device except in the request to api.anthropic.com.
// Direct browser calls need the dangerous-direct-browser-access header, which
// is the supported way to build a keyless-backend personal app.

import { state } from "./state.js";

const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";

// Effort and adaptive thinking are Claude 5 features; Haiku 4.5 rejects them.
function supportsEffort(model) {
  return model === "claude-opus-5" || model === "claude-sonnet-5";
}

const MEAL_SCHEMA = {
  type: "object",
  properties: {
    label: {
      type: "string",
      description: "Short name for the whole entry, e.g. 'Eggs on toast + flat white'",
    },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
    assumptions: {
      type: "string",
      description: "One or two sentences on portion sizes or preparation you had to assume. Empty string if none.",
    },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          quantity: { type: "string", description: "e.g. '2 large', '150 g', '1 slice'" },
          kcal: { type: "number" },
          protein: { type: "number", description: "grams" },
          carbs: { type: "number", description: "grams" },
          fat: { type: "number", description: "grams" },
          fiber: { type: "number", description: "grams" },
          sugar: { type: "number", description: "grams" },
          satFat: { type: "number", description: "grams of saturated fat" },
          sodium: { type: "number", description: "milligrams" },
        },
        required: ["name", "quantity", "kcal", "protein", "carbs", "fat", "fiber", "sugar", "satFat", "sodium"],
        additionalProperties: false,
      },
    },
  },
  required: ["label", "confidence", "assumptions", "items"],
  additionalProperties: false,
};

const MEAL_SYSTEM = `You estimate nutrition for a personal food diary. The user describes what they ate in plain language, or sends a photo of it.

Break the meal into its component foods and give per-item estimates: calories, protein, carbohydrate, fat, fibre, sugar, saturated fat and sodium. Weights are grams; sodium is milligrams.

Portions: when the user gives a weight or a count, use it. When they don't, assume a typical home or restaurant portion for that food and say so in the assumptions field. Do not ask clarifying questions — commit to a sensible estimate. Composite dishes (a sandwich, a curry, a burrito) should be split into their main components rather than logged as one opaque item, unless the user names a specific packaged product.

Accuracy over roundness: use the real values you know for common foods rather than tidy numbers. A cooked chicken breast is not exactly 200 kcal. Cooking method matters — fried, roasted in oil and grilled differ materially, as do added butter, oil, dressings and sauces the user mentions or that are obviously present.

Set confidence to "high" when quantities are specific and the foods are unambiguous, "medium" for typical everyday descriptions, and "low" when you are largely guessing at portion size or preparation.

Keep the assumptions field to what actually changes the numbers. If you assumed nothing, return an empty string.`;

const COACH_SYSTEM = `You are reviewing a person's food diary and giving them a read on how things are going.

You will get a JSON summary: their daily targets, per-day totals, macro averages, weight readings and most-logged foods. Nothing else — no photos, no personal identifiers.

Write for someone glancing at their phone. Structure it as:

WHAT'S GOING WELL
one to three specific observations, each citing the actual numbers.

WHAT TO WATCH
one to three specific issues, each citing the actual numbers.

THIS WEEK
two or three concrete, small changes they could actually make, tied to foods that already appear in their diary.

Be specific and quantitative — "your protein averages 82 g against a 130 g target, mostly because breakfast rarely has any" beats "try to eat more protein". Point at patterns in the data: weekday versus weekend, days that run over, meals that carry most of the calories.

Say plainly when the data is too thin to conclude something rather than inventing a trend from three days. Note that entries are AI estimates and carry real error, so small differences are noise.

You are not a doctor or a dietitian. Don't diagnose anything, don't discuss disordered eating patterns as if you could assess them, and if the numbers look concerning (very low intake, rapid weight loss) say the useful thing is to talk to a professional rather than adjusting an app target. Keep the whole response under 300 words and use plain text — no markdown headings, bold or bullet characters.`;

function headers() {
  return {
    "content-type": "application/json",
    "x-api-key": state.settings.apiKey.trim(),
    "anthropic-version": API_VERSION,
    "anthropic-dangerous-direct-browser-access": "true",
  };
}

async function request(body) {
  if (!state.settings.apiKey.trim()) {
    throw new Error("No Claude API key set. Add one in Settings.");
  }

  let res;
  try {
    res = await fetch(API_URL, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Couldn't reach Anthropic. Check your connection.");
  }

  if (!res.ok) {
    let detail = "";
    try {
      const err = await res.json();
      detail = err?.error?.message || "";
    } catch {
      /* body wasn't JSON */
    }
    if (res.status === 401) throw new Error("Claude rejected the API key. Check it in Settings.");
    if (res.status === 429) throw new Error("Rate limited by Anthropic. Wait a moment and try again.");
    if (res.status === 400 && detail.includes("credit")) {
      throw new Error("Your Anthropic account is out of credit.");
    }
    throw new Error(detail || `Anthropic returned ${res.status}.`);
  }

  const data = await res.json();

  if (data.stop_reason === "refusal") {
    throw new Error("Claude declined to answer that one. Try rewording it.");
  }
  if (data.stop_reason === "max_tokens") {
    throw new Error("The reply was cut short. Try describing fewer items at once.");
  }

  const text = (data.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");

  if (!text.trim()) throw new Error("Claude returned an empty response.");
  return text;
}

/**
 * Estimate nutrition for a described and/or photographed meal.
 * @param {{text: string, image: {mediaType: string, data: string}|null, hints: string[]}} input
 */
export async function estimateMeal({ text, image, hints }) {
  const model = state.settings.model;
  const content = [];

  if (image) {
    content.push({
      type: "image",
      source: { type: "base64", media_type: image.mediaType, data: image.data },
    });
  }

  let prompt = text?.trim()
    ? `The user ate:\n\n${text.trim()}`
    : "Estimate the nutrition of the meal in this photo.";

  if (image && text?.trim()) {
    prompt = `The user ate what's in this photo. Their own description:\n\n${text.trim()}\n\nUse the photo to judge portion sizes; use the description for anything the photo can't show.`;
  }

  if (hints?.length) {
    prompt += `\n\nFoods this user logs often, for naming and portion consistency: ${hints.join(", ")}.`;
  }

  content.push({ type: "text", text: prompt });

  const body = {
    model,
    max_tokens: 4000,
    system: MEAL_SYSTEM,
    messages: [{ role: "user", content }],
    output_config: { format: { type: "json_schema", schema: MEAL_SCHEMA } },
  };
  if (supportsEffort(model)) body.output_config.effort = "low";

  const raw = await request(body);

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Couldn't read Claude's estimate. Try again.");
  }
  if (!Array.isArray(parsed.items) || parsed.items.length === 0) {
    throw new Error("Claude couldn't identify any food there. Try adding more detail.");
  }
  return parsed;
}

/** Free-text coaching over an aggregate summary. */
export async function coachInsights(summary) {
  const model = state.settings.model;
  const body = {
    model,
    max_tokens: 2000,
    system: COACH_SYSTEM,
    messages: [
      {
        role: "user",
        content: `Here is my diary summary:\n\n${JSON.stringify(summary, null, 2)}`,
      },
    ],
  };
  if (supportsEffort(model)) body.output_config = { effort: "medium" };
  return request(body);
}

/** Cheap round-trip used by the Settings "Test connection" button. */
export async function testConnection() {
  const model = state.settings.model;
  const body = {
    model,
    max_tokens: 16,
    messages: [{ role: "user", content: "Reply with the single word: ready" }],
  };
  if (supportsEffort(model)) body.output_config = { effort: "low" };
  const text = await request(body);
  return text.trim();
}

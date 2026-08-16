# Calorie Keeper

A personal calorie and macro diary that runs as a web app on your phone's home screen.

You describe what you ate in plain language (or photograph it), Claude estimates the calories and macros, and the diary is stored as JSON in a GitHub repo you own. No backend, no account, no subscription — just a static site and two API keys that never leave your phone.

## What it does

- **Log by description or photo.** "Two scrambled eggs on sourdough with butter, and a flat white" → a per-item breakdown with calories, protein, carbs, fat, fibre, sugar, saturated fat and sodium.
- **Correct anything before saving.** Every number in the estimate is editable, and you can add or remove items.
- **Daily targets.** Either calculated from your body stats and goal (Mifflin-St Jeor → TDEE → goal adjustment) or set by hand.
- **Favourites.** One-tap re-logging for meals you eat often, with no API call.
- **Weight tracking** with a trend line.
- **Insights.** Averages, days on target, logging streak, macro split, most-logged foods, calorie chart — plus a Coach button that sends the aggregate numbers to Claude for a specific read on how things are going.
- **Works offline.** Everything is cached locally; changes sync to GitHub when you're back online.

## Setup

### 1. Two repos

| Repo | Visibility | Purpose |
|---|---|---|
| `calorie-keeper` | **public** | The app itself. GitHub Pages needs public on a free account. |
| `calorie-data` | **private** | Your food log. Private, so nobody can read what you ate. |

Create both from [github.com/new](https://github.com/new). Leave `calorie-data` completely empty — the app creates the files it needs.

### 2. Push the app

```bash
git remote add origin https://github.com/YOUR-USERNAME/calorie-keeper.git
git push -u origin main
```

Then in the `calorie-keeper` repo: **Settings → Pages → Source: Deploy from a branch → main / (root) → Save**. After a minute the app is live at `https://YOUR-USERNAME.github.io/calorie-keeper/`.

### 3. Get the two keys

**Anthropic API key** — from [console.anthropic.com](https://console.anthropic.com/settings/keys). You pay per use; a typical meal estimate is a fraction of a penny. Note the app is billed against your own key.

**GitHub token** — [github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new), a *fine-grained* token:
- Repository access: **Only select repositories** → `calorie-data`
- Permissions → Repository permissions → **Contents: Read and write**
- Nothing else. Set an expiry you're comfortable with; you'll re-paste it when it lapses.

### 4. Configure the app

Open the Pages URL on your phone, go to **Settings**, and fill in:

- **Claude API** — paste the key, pick a model, tap *Test connection*.
- **GitHub sync** — token, your username as Owner, `calorie-data` as Repo, `main` as Branch, `data` as Folder. Tap *Sync now*.
- **Daily targets** — your stats and goal.

### 5. Add to your home screen

In Safari: **Share → Add to Home Screen**. It then opens full-screen with no browser chrome, like a native app.

> iOS doesn't allow web apps on the *lock* screen — only the home screen. Put it in your dock or the first home-screen row for one-swipe access.

## How your data is stored

```
calorie-data/
  data/
    profile.json     targets, body stats, favourites
    2026-08.json     one file per month, keyed by day
    2026-09.json
```

Each device keeps a full local copy and syncs on open, on change (debounced), and when you come back online. Sync is pull → merge → push: entries are merged by id with newest-wins, and deletions are tombstones, so two phones editing the same day converge instead of overwriting each other.

**Your API keys are never written to the repo.** They live in `localStorage` on the device only, which also means each device is configured separately.

## Cost and privacy notes

- Each logged meal is one Claude call. Photos cost more than text because images use more tokens; the app downscales to 1200px before uploading to keep that in check.
- Photos are sent to Anthropic for the estimate and then discarded — they're never written to your repo.
- The Coach only sends aggregate totals: daily calorie and macro numbers, weight readings and food names. No photos, no free text.
- Switching the model in Settings changes cost per log substantially — Haiku 4.5 is the cheapest, Opus 5 the most accurate.

## Accuracy

Every number is an estimate from a language model reading a description. It's good for tracking trends and staying roughly on target; it is not a food scale. Weigh things and correct the numbers when precision matters.

Targets come from the Mifflin-St Jeor equation with a standard activity multiplier — a population average, not a measurement of you. They're a starting point to adjust from once you see how your weight actually responds. Not medical advice.

## Local development

```bash
python -m http.server 5178
```

Then open `http://localhost:5178`. It's plain ES modules, no build step.

```
index.html        all screens
styles.css
js/state.js       storage, merge rules
js/targets.js     BMR/TDEE maths
js/claude.js      Anthropic API client
js/github.js      sync engine
js/insights.js    statistics
js/ui.js          rendering
js/app.js         wiring
sw.js             offline cache
```

/* =====================================================================
   Meal Tracker
   - Scan a barcode -> look the product up on Open Food Facts (free API)
   - Pick an amount -> macros are calculated and saved to the day's diary
   - Everything is stored locally in the browser (localStorage)
   ===================================================================== */

const MEALS = ["Breakfast", "Lunch", "Dinner", "Snacks"];
const STORAGE_KEY = "mealtracker:v1";
const OFF_FIELDS =
  "code,product_name,product_name_en,product_name_de,brands,nutriments,serving_quantity,serving_size,image_front_small_url";

/* ---------------------------------------------------------------------
   Data / storage
   state = {
     goals:  { kcal, protein, carbs, fat },
     days:   { "2026-11-28": [ { id, meal, grams, food } ] },
     recent: [ food, ... ]           // most recently used foods
   }
   food = { id, name, brand, barcode, image, per100: {kcal,protein,carbs,fat}, servingG, servingLabel }

   Added for weight tracking (see goals.js):
     profile: { sex, age, height, activity, goal, pace, targetWeight, autoGoals }
     weights: [ { date: "2026-11-28", kg: 72.4 } ]   // sorted by date

   Added for workouts (see exercise.js):
     exercise: { "2026-11-28": [ { id, source, name, type, start, minutes, km, kcal, avgHr } ] }
     hiddenWorkouts: [ stravaId, ... ]   // Strava workouts you deleted (so they don't come back)
     strava: { clientId, clientSecret, accessToken, refreshToken, expiresAt, athlete, lastSync }
--------------------------------------------------------------------- */
const defaultState = () => ({
  goals: { kcal: 2200, protein: 140, carbs: 250, fat: 70 },
  days: {},
  recent: [],
  profile: {
    sex: "male", age: 17, height: 175, activity: 1.55,
    goal: "maintain", pace: 0.5, targetWeight: null, autoGoals: true,
    exerciseShare: 0.5, // how much of the burned workout calories you get to eat back (0, 0.5, 0.75, 1)
    mealSplit: { Breakfast: 25, Lunch: 35, Dinner: 30, Snacks: 10 }, // % of daily calories per meal (meals.js)
    redistribute: true, // move a skipped meal's calories to the other meals
  },
  weights: [],
  exercise: {},
  hiddenWorkouts: [],
  strava: null,
});

/** Fill in any missing fields (e.g. data saved by an older version of the app). */
function normalizeState(data) {
  const d = defaultState();
  return { ...d, ...data, profile: { ...d.profile, ...(data.profile || {}) }, weights: data.weights || [] };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return normalizeState(JSON.parse(raw));
  } catch (e) {
    console.warn("Could not load saved data", e);
  }
  return defaultState();
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    toast("Could not save – storage is full or blocked.");
  }
}

let state = loadState();
let currentDate = todayISO();

/* ---------------------------------------------------------------------
   Helpers
--------------------------------------------------------------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function todayISO() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

function shiftDate(iso, days) {
  const d = new Date(iso + "T12:00:00");
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function prettyDate(iso) {
  const t = todayISO();
  if (iso === t) return "Today";
  if (iso === shiftDate(t, -1)) return "Yesterday";
  if (iso === shiftDate(t, 1)) return "Tomorrow";
  return new Date(iso + "T12:00:00").toLocaleDateString(undefined, {
    weekday: "short", day: "numeric", month: "short",
  });
}

const round = (n, d = 0) => {
  const f = 10 ** d;
  return Math.round((Number(n) || 0) * f) / f;
};

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function escapeHTML(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

let toastTimer;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 2600);
}

/** Macros for a given food and amount in grams. */
function macrosFor(food, grams) {
  const k = grams / 100;
  return {
    kcal: food.per100.kcal * k,
    protein: food.per100.protein * k,
    carbs: food.per100.carbs * k,
    fat: food.per100.fat * k,
  };
}

function sumMacros(entries) {
  return entries.reduce(
    (acc, e) => {
      const m = macrosFor(e.food, e.grams);
      acc.kcal += m.kcal; acc.protein += m.protein; acc.carbs += m.carbs; acc.fat += m.fat;
      return acc;
    },
    { kcal: 0, protein: 0, carbs: 0, fat: 0 }
  );
}

const dayEntries = () => state.days[currentDate] || [];

/* ---------------------------------------------------------------------
   Open Food Facts
--------------------------------------------------------------------- */

/** Turn an Open Food Facts product into our own food object. */
function foodFromOFF(p) {
  const n = p.nutriments || {};
  let kcal = n["energy-kcal_100g"];
  if (kcal == null && n["energy_100g"] != null) kcal = n["energy_100g"] / 4.184; // kJ -> kcal
  const servingG = Number(p.serving_quantity) || null;
  return {
    id: p.code || uid(),
    barcode: p.code || "",
    name: p.product_name || p.product_name_en || p.product_name_de || "Unnamed product",
    brand: (Array.isArray(p.brands) ? p.brands[0] || "" : (p.brands || "").split(",")[0]).trim(),
    image: p.image_front_small_url || "",
    per100: {
      kcal: Number(kcal) || 0,
      protein: Number(n.proteins_100g) || 0,
      carbs: Number(n.carbohydrates_100g) || 0,
      fat: Number(n.fat_100g) || 0,
    },
    hasNutrition: kcal != null,
    servingG,
    servingLabel: p.serving_size || (servingG ? `${servingG} g` : ""),
  };
}

async function lookupBarcode(code) {
  const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=${OFF_FIELDS}`;
  const res = await fetch(url);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("HTTP " + res.status);
  const data = await res.json();
  if (data.status !== 1 || !data.product) return null;
  return foodFromOFF({ code, ...data.product });
}

async function searchFoods(query) {
  // Open Food Facts' search service ("search-a-licious")
  const url =
    `https://search.openfoodfacts.org/search?page_size=25&q=${encodeURIComponent(query)}&fields=${OFF_FIELDS}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("HTTP " + res.status);
  const data = await res.json();
  return (data.hits || []).map(foodFromOFF).filter((f) => f.hasNutrition);
}

/* ---------------------------------------------------------------------
   Rendering the diary
--------------------------------------------------------------------- */
function render() {
  $("#dateLabel").textContent = prettyDate(currentDate);
  $("#datePicker").value = currentDate;

  const entries = dayEntries();
  const total = sumMacros(entries);
  // Today's goal = base goal + the share of workout calories you earn back.
  // The extra calories go to carbs, the main fuel for training.
  const bonus = exerciseBonus(currentDate);
  const g = { ...state.goals, kcal: state.goals.kcal + bonus, carbs: state.goals.carbs + bonus / 4 };

  // Calorie ring:  Goal − Food + Exercise = Remaining
  const left = g.kcal - total.kcal;
  $("#calGoal").textContent = round(state.goals.kcal);
  $("#calEaten").textContent = round(total.kcal);
  $("#calExercise").textContent = round(bonus);
  $("#calLeft").textContent = round(Math.abs(left));
  $("#calLeftLabel").textContent = left >= 0 ? "kcal left" : "kcal over";
  const ring = $("#calRing");
  const C = 2 * Math.PI * 52;
  const pct = g.kcal > 0 ? Math.min(total.kcal / g.kcal, 1) : 0;
  ring.style.strokeDasharray = C;
  ring.style.strokeDashoffset = C * (1 - pct);
  ring.classList.toggle("over", left < 0);

  // Macro bars
  for (const key of ["protein", "carbs", "fat"]) {
    const box = $(`.macro[data-macro="${key}"]`);
    $(".macro-val", box).textContent = `${round(total[key])} / ${round(g[key])} g`;
    const fill = $(".bar-fill", box);
    fill.style.width = (g[key] > 0 ? Math.min(total[key] / g[key], 1) * 100 : 0) + "%";
    fill.classList.toggle("over", total[key] > g[key] * 1.05);
  }

  // Small label under the summary: which goal the numbers are based on
  const goalNames = { lose: "Losing fat", maintain: "Maintaining weight", gain: "Building muscle" };
  $("#goalTag").textContent = state.profile.autoGoals && state.weights.length
    ? `🎯 ${goalNames[state.profile.goal]} · based on ${latestWeight()} kg`
    : "";

  // Meals, each with its own calorie target (meals.js)
  const targets = mealTargets(currentDate, g, entries);
  $("#meals").innerHTML = MEALS.map((meal) => {
    const list = entries.filter((e) => e.meal === meal);
    const kcal = sumMacros(list).kcal;
    const items = list
      .map((e) => {
        const m = macrosFor(e.food, e.grams);
        const sub = [e.food.brand, `${round(e.grams)} g`, `P ${round(m.protein)} · C ${round(m.carbs)} · F ${round(m.fat)}`]
          .filter(Boolean).join(" · ");
        return `<li class="entry" data-id="${e.id}">
            <div><div class="entry-name">${escapeHTML(e.food.name)}</div>
            <div class="entry-sub">${escapeHTML(sub)}</div></div>
            <div class="entry-kcal">${round(m.kcal)}</div>
          </li>`;
      })
      .join("");
    return `<section class="card meal${targets[meal].skipped ? " skipped" : ""}">
        ${mealHeadHTML(meal, kcal, targets[meal], targets)}
        <ul class="entries">${items}</ul>
        <button class="add-food" data-meal="${meal}">+ Add food</button>
      </section>`;
  }).join("");

  renderExerciseCard();
}

/* ---------------------------------------------------------------------
   Sheets (bottom pop-ups)
--------------------------------------------------------------------- */
function openSheet(id) { $(id).hidden = false; }
function closeSheet(id) {
  $(id).hidden = true;
  if (id === "#addSheet") stopScanner();
}

$$(".sheet").forEach((sheet) => {
  sheet.addEventListener("click", (e) => {
    if (e.target === sheet || e.target.closest("[data-close]")) closeSheet("#" + sheet.id);
  });
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const open = $$(".sheet").reverse().find((s) => !s.hidden);
  if (open) closeSheet("#" + open.id);
});

/* ---------- Add-food sheet with tabs ---------- */
let activeMeal = "Breakfast";

function openAddSheet(meal) {
  activeMeal = meal;
  $("#addMealName").textContent = meal;
  openSheet("#addSheet");
  switchTab(state.recent.length && !hasCameraSupport() ? "recent" : "scan");
}

function switchTab(name) {
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  $$(".tab-panel").forEach((p) => (p.hidden = p.dataset.panel !== name));
  if (name === "scan") startScanner(); else stopScanner();
  if (name === "recent") renderRecent();
  if (name === "search") setTimeout(() => $("#searchInput").focus(), 50);
}
$$(".tab").forEach((t) => t.addEventListener("click", () => switchTab(t.dataset.tab)));

/* ---------- Barcode scanner ---------- */
let scanner = null;
let scannerRunning = false;
let lookupBusy = false;

function hasCameraSupport() {
  return window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof Html5Qrcode !== "undefined";
}

async function startScanner() {
  const hint = $("#scanHint");
  if (scannerRunning) return;
  if (!window.isSecureContext) {
    hint.textContent = "Camera needs HTTPS (or localhost). Type the barcode below instead.";
    return;
  }
  if (typeof Html5Qrcode === "undefined") {
    hint.textContent = "Scanner library failed to load (offline?). Type the barcode below.";
    return;
  }
  hint.textContent = "Starting camera…";
  try {
    const F = Html5QrcodeSupportedFormats;
    scanner ??= new Html5Qrcode("reader", {
      formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128],
      useBarCodeDetectorIfSupported: true,
      verbose: false,
    });
    await scanner.start(
      { facingMode: "environment" },
      { fps: 10, qrbox: (w, h) => ({ width: Math.min(w * 0.85, 320), height: Math.min(h * 0.45, 160) }) },
      onScanSuccess,
      () => {} // called on every frame without a barcode – ignore
    );
    scannerRunning = true;
    hint.textContent = "Point your camera at the barcode.";
  } catch (err) {
    console.warn(err);
    hint.textContent = "Couldn't open the camera (" + (err?.name || err) + "). Type the barcode below.";
  }
}

async function stopScanner() {
  if (scanner && scannerRunning) {
    scannerRunning = false;
    try { await scanner.stop(); } catch {}
  }
}

async function onScanSuccess(code) {
  if (lookupBusy) return;
  if (navigator.vibrate) navigator.vibrate(60);
  await stopScanner();
  handleBarcode(code);
}

async function handleBarcode(code) {
  code = String(code).trim();
  if (!/^\d{6,14}$/.test(code)) return toast("That doesn't look like a product barcode.");
  lookupBusy = true;
  $("#scanHint").textContent = `Looking up ${code}…`;
  try {
    const food = await lookupBarcode(code);
    if (!food) {
      $("#scanHint").textContent = `Product ${code} not found. Add it under “Custom”.`;
      toast("Product not in Open Food Facts yet.");
      pendingBarcode = code;
      switchTab("custom");
      return;
    }
    if (!food.hasNutrition) toast("No nutrition data for this product – please check the values.");
    $("#scanHint").textContent = "Point your camera at the barcode.";
    openFoodSheet({ food, meal: activeMeal });
  } catch (err) {
    console.warn(err);
    toast("Lookup failed – check your internet connection.");
    $("#scanHint").textContent = "Lookup failed. Try again.";
  } finally {
    lookupBusy = false;
  }
}

$("#manualBarcode").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("#barcodeInput").value;
  $("#barcodeInput").value = "";
  stopScanner();
  handleBarcode(v);
});

/* ---------- Search ---------- */
function resultItem(food) {
  const img = food.image
    ? `<img src="${escapeHTML(food.image)}" alt="" loading="lazy" />`
    : `<div class="ph"></div>`;
  const sub = [food.brand, `${round(food.per100.kcal)} kcal / 100 g`].filter(Boolean).join(" · ");
  return `<li data-id="${escapeHTML(food.id)}">${img}
      <div><div class="r-name">${escapeHTML(food.name)}</div><div class="r-sub">${escapeHTML(sub)}</div></div></li>`;
}

let lastResults = [];
$("#searchForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("#searchInput").value.trim();
  if (!q) return;
  const list = $("#searchResults");
  list.innerHTML = `<li class="empty">Searching…</li>`;
  try {
    lastResults = await searchFoods(q);
    list.innerHTML = lastResults.length
      ? lastResults.map(resultItem).join("")
      : `<li class="empty">Nothing found. Try another word or add a custom food.</li>`;
  } catch (err) {
    console.warn(err);
    list.innerHTML = `<li class="empty">Search failed – the server may be busy. Try again.</li>`;
  }
});
$("#searchResults").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-id]");
  const food = li && lastResults.find((f) => f.id === li.dataset.id);
  if (food) openFoodSheet({ food, meal: activeMeal });
});

/* ---------- Recent ---------- */
function renderRecent() {
  $("#recentList").innerHTML = state.recent.length
    ? state.recent.map(resultItem).join("")
    : `<li class="empty">Foods you add will show up here.</li>`;
}
$("#recentList").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-id]");
  const food = li && state.recent.find((f) => f.id === li.dataset.id);
  if (food) openFoodSheet({ food, meal: activeMeal });
});

function rememberFood(food) {
  state.recent = [food, ...state.recent.filter((f) => f.id !== food.id)].slice(0, 30);
}

/* ---------- Custom food ---------- */
let pendingBarcode = null; // set when a scanned product wasn't found
$("#customForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const food = {
    id: pendingBarcode || "custom-" + uid(),
    barcode: pendingBarcode || "",
    name: fd.get("name").trim(),
    brand: "",
    image: "",
    per100: {
      kcal: Number(fd.get("kcal")) || 0,
      protein: Number(fd.get("protein")) || 0,
      carbs: Number(fd.get("carbs")) || 0,
      fat: Number(fd.get("fat")) || 0,
    },
    hasNutrition: true,
    servingG: null,
    servingLabel: "",
  };
  pendingBarcode = null;
  e.target.reset();
  openFoodSheet({ food, meal: activeMeal });
});

/* ---------------------------------------------------------------------
   Food detail sheet: choose amount + meal, then save
--------------------------------------------------------------------- */
let editing = null; // { food, meal, entryId? }

function openFoodSheet({ food, meal, grams, entryId }) {
  editing = { food, meal, entryId };
  $("#foodTitle").textContent = food.name;
  $("#foodBrand").textContent = food.brand;
  $("#foodBarcode").textContent = food.barcode ? "Barcode " + food.barcode : "";
  const img = $("#foodImg");
  if (food.image) img.src = food.image; else img.removeAttribute("src");

  // Units: grams, and the product's serving size if known
  const unit = $("#unitSelect");
  unit.innerHTML = `<option value="1">g</option>` +
    (food.servingG ? `<option value="${food.servingG}">serving (${escapeHTML(food.servingLabel)})</option>` : "");

  if (grams != null) {
    unit.value = "1";
    $("#amountInput").value = round(grams, 1);
  } else if (food.servingG) {
    unit.value = String(food.servingG);
    $("#amountInput").value = 1;
  } else {
    unit.value = "1";
    $("#amountInput").value = 100;
  }

  $("#mealSelect").innerHTML = MEALS.map((m) => `<option ${m === meal ? "selected" : ""}>${m}</option>`).join("");
  $("#saveEntry").textContent = entryId ? "Save" : "Add";
  $("#deleteEntry").hidden = !entryId;
  updateFoodMacros();
  openSheet("#foodSheet");
}

function currentGrams() {
  return (Number($("#amountInput").value) || 0) * Number($("#unitSelect").value);
}

function updateFoodMacros() {
  if (!editing) return;
  const m = macrosFor(editing.food, currentGrams());
  $("#fKcal").textContent = round(m.kcal);
  $("#fProtein").textContent = round(m.protein, 1);
  $("#fCarbs").textContent = round(m.carbs, 1);
  $("#fFat").textContent = round(m.fat, 1);
}
$("#amountInput").addEventListener("input", updateFoodMacros);
$("#unitSelect").addEventListener("change", () => {
  // Keep the same total amount when switching between g and servings
  $("#amountInput").value = $("#unitSelect").value === "1" ? (editing.food.servingG ?? 100) : 1;
  updateFoodMacros();
});

$("#saveEntry").addEventListener("click", () => {
  const grams = currentGrams();
  if (grams <= 0) return toast("Enter an amount.");
  const meal = $("#mealSelect").value;
  const list = (state.days[currentDate] ||= []);

  if (editing.entryId) {
    const entry = list.find((e) => e.id === editing.entryId);
    if (entry) Object.assign(entry, { grams, meal });
  } else {
    list.push({ id: uid(), meal, grams, food: editing.food });
    toast(`Added ${editing.food.name} to ${meal}`);
  }
  rememberFood(editing.food);
  saveState();
  render();
  closeSheet("#foodSheet");
  closeSheet("#addSheet");
});

$("#deleteEntry").addEventListener("click", () => {
  state.days[currentDate] = dayEntries().filter((e) => e.id !== editing.entryId);
  saveState();
  render();
  closeSheet("#foodSheet");
  toast("Entry deleted");
});

/* ---------------------------------------------------------------------
   Diary interactions
--------------------------------------------------------------------- */
$("#meals").addEventListener("click", (e) => {
  const add = e.target.closest(".add-food");
  if (add) return openAddSheet(add.dataset.meal);
  const li = e.target.closest(".entry");
  if (li) {
    const entry = dayEntries().find((x) => x.id === li.dataset.id);
    if (entry) openFoodSheet({ food: entry.food, meal: entry.meal, grams: entry.grams, entryId: entry.id });
  }
});

$("#prevDay").addEventListener("click", () => { currentDate = shiftDate(currentDate, -1); render(); });
$("#nextDay").addEventListener("click", () => { currentDate = shiftDate(currentDate, 1); render(); });
$("#datePicker").addEventListener("change", (e) => { if (e.target.value) { currentDate = e.target.value; render(); } });

/* ---------------------------------------------------------------------
   Switching between the Diary / Weight / Goals views
--------------------------------------------------------------------- */
const VIEW_TITLES = { weight: "Weight", goals: "Goals" };
let currentView = "diary";

function showView(name) {
  currentView = name;
  $$(".view").forEach((v) => (v.hidden = v.id !== "view-" + name));
  $$(".bottom-nav button").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  // The date arrows only make sense in the diary
  const isDiary = name === "diary";
  $("#dateWrap").hidden = !isDiary;
  $("#prevDay").style.visibility = $("#nextDay").style.visibility = isDiary ? "" : "hidden";
  $("#viewTitle").hidden = isDiary;
  $("#viewTitle").textContent = VIEW_TITLES[name] || "";
  window.scrollTo(0, 0);
  if (name === "weight") renderWeight();
  if (name === "goals") { renderGoals(); renderMealPlan(); renderWorkoutSettings(); }
}
$$(".bottom-nav button").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));

/* ---------------------------------------------------------------------
   Export / import (backup your data as a JSON file)
--------------------------------------------------------------------- */
$("#exportBtn").addEventListener("click", () => {
  // Leave out the Strava login so a shared backup file can't access your account
  const { strava, ...backup } = state;
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `meal-tracker-${todayISO()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});
$("#importFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || typeof data.days !== "object") throw new Error("bad file");
    if (!confirm("Replace all current data with this backup?")) return;
    state = normalizeState({ ...data, strava: state.strava }); // keep the current Strava connection
    saveState();
    render();
    showView(currentView);
    toast("Data imported");
  } catch {
    toast("That file isn't a valid backup.");
  } finally {
    e.target.value = "";
  }
});

// The first render() happens at the end of goals.js, once everything is loaded.

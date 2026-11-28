/* =====================================================================
   Meal plan: how many calories each meal should have
   - Daily goal × the meal's share (e.g. lunch 35 %)
   - If you skip a meal, its share is moved to the other meals that day
   Uses helpers and `state` from app.js.
   ===================================================================== */

const MEAL_PRESETS = {
  balanced: { label: "Balanced", split: { Breakfast: 25, Lunch: 35, Dinner: 30, Snacks: 10 } },
  noBreakfast: { label: "No breakfast", split: { Breakfast: 0, Lunch: 45, Dinner: 40, Snacks: 15 } },
  bigBreakfast: { label: "Big breakfast", split: { Breakfast: 35, Lunch: 30, Dinner: 25, Snacks: 10 } },
  snacker: { label: "Smaller meals + snacks", split: { Breakfast: 20, Lunch: 25, Dinner: 25, Snacks: 30 } },
};

// A main meal counts as skipped if it's still empty after this time (24 h clock)
const MEAL_ENDS = { Breakfast: "11:00", Lunch: "15:00", Dinner: "21:30" };
const MAIN_MEALS = ["Breakfast", "Lunch", "Dinner"];
const round10 = (n) => Math.round(n / 10) * 10; // e.g. 768 → 770

/** Is this (empty) meal over, so we can treat it as skipped? */
function mealIsOver(meal, date, hasEntries) {
  const today = todayISO();
  if (date < today) return true;   // a past day: every empty meal was skipped
  if (date > today) return false;  // a future day: nothing is skipped yet
  if (meal === "Snacks") return false; // snacks can still happen any time today
  // You already logged a later main meal (e.g. lunch) → breakfast is skipped
  const later = MAIN_MEALS.slice(MAIN_MEALS.indexOf(meal) + 1);
  if (later.some(hasEntries)) return true;
  // Or it's past the meal's usual time
  const now = new Date().toTimeString().slice(0, 5);
  return now > MEAL_ENDS[meal];
}

/**
 * Calorie (and protein) target for every meal on a given day.
 * goal = that day's goals (already including workout calories).
 * Returns { Breakfast: { kcal, protein, share, skipped, gotFrom: [...] }, ... }
 */
function mealTargets(date, goal, entries) {
  const split = state.profile.mealSplit;
  const hasEntries = (m) => entries.some((e) => e.meal === m);

  const skipped = {};
  for (const m of MEALS) {
    skipped[m] = state.profile.redistribute && split[m] > 0 && !hasEntries(m) && mealIsOver(m, date, hasEntries);
  }
  let active = MEALS.filter((m) => !skipped[m] && split[m] > 0);
  // Nothing logged at all on that day → don't mark everything as skipped
  if (!active.length) {
    MEALS.forEach((m) => (skipped[m] = false));
    active = MEALS.filter((m) => split[m] > 0);
  }

  const activeSum = active.reduce((s, m) => s + split[m], 0) || 1;
  const skippedNames = MEALS.filter((m) => skipped[m]);

  return Object.fromEntries(MEALS.map((m) => {
    const share = skipped[m] ? 0 : split[m] / activeSum; // e.g. lunch 35 / 75 = 47 % if breakfast (25) was skipped
    return [m, {
      share,
      kcal: goal.kcal * share,
      protein: goal.protein * share,
      skipped: skipped[m],
      gotFrom: share > 0 ? skippedNames : [],
    }];
  }));
}

/** The header of a meal card in the diary: "Lunch   420 / 770 kcal" + progress bar. */
function mealHeadHTML(meal, eaten, t) {
  if (t.kcal <= 0 && !t.skipped) {
    // 0 % planned for this meal
    return `<div class="meal-head"><h3>${meal}</h3><span class="meal-target"><b>${round(eaten)}</b> kcal</span></div>`;
  }
  if (t.skipped) {
    return `<div class="meal-head"><h3>${meal}</h3><span class="meal-target">Skipped</span>
      <span class="meal-note">Its calories were moved to your other meals.</span></div>`;
  }
  const pct = Math.min(eaten / t.kcal, 1) * 100;
  const over = eaten > t.kcal * 1.1;
  const left = t.kcal - eaten;
  const status = eaten === 0
    ? `Aim for about ${round10(t.kcal)} kcal and ${round(t.protein)} g protein`
    : left >= 0 ? `${round(left)} kcal left · ${round(t.protein)} g protein planned`
    : `${round(-left)} kcal over – later meals can be a bit lighter`;
  const boost = t.gotFrom.length
    ? `<span class="meal-note boost">+ includes ${t.gotFrom.map((m) => m.toLowerCase()).join(" & ")} calories</span>` : "";
  return `<div class="meal-head">
      <h3>${meal}</h3>
      <span class="meal-target${over ? " over" : ""}"><b>${round(eaten)}</b> / ${round(t.kcal)} kcal</span>
      <div class="bar"><div class="bar-fill${over ? " over" : ""}" style="width:${pct}%"></div></div>
      <span class="meal-note">${status}</span>
      ${boost}
    </div>`;
}

/* ---------------------------------------------------------------------
   Meal plan settings (Goals tab)
--------------------------------------------------------------------- */
function renderMealPlan() {
  const split = state.profile.mealSplit;
  const active = Object.entries(MEAL_PRESETS).find(([, p]) => MEALS.every((m) => p.split[m] === split[m]))?.[0];
  $("#mealPresets").innerHTML = Object.entries(MEAL_PRESETS)
    .map(([k, p]) => `<button type="button" data-preset="${k}" class="${k === active ? "active" : ""}">${p.label}</button>`)
    .join("");
  $("#mealSliders").innerHTML = MEALS.map((m) => `
    <div class="slider-row">
      <span>${m}</span>
      <input type="range" min="0" max="70" step="5" value="${split[m]}" data-meal="${m}" aria-label="${m} share" />
      <span class="val"><b>${split[m]} %</b> · ${round10((state.goals.kcal * split[m]) / 100)} kcal</span>
    </div>`).join("");
  $("#redistribute").checked = state.profile.redistribute;
}

/**
 * Set one meal's share and spread the difference over the other meals,
 * in proportion to their current shares, so the total stays 100 %.
 */
function setMealShare(meal, value) {
  const split = { ...state.profile.mealSplit, [meal]: value };
  const others = MEALS.filter((m) => m !== meal);
  const rest = 100 - value;
  const otherSum = others.reduce((s, m) => s + split[m], 0);
  for (const m of others) {
    split[m] = otherSum > 0 ? (split[m] / otherSum) * rest : rest / others.length;
  }
  // Round to whole 5 % steps and fix any rounding error on the biggest other meal
  for (const m of others) split[m] = Math.round(split[m] / 5) * 5;
  const diff = 100 - MEALS.reduce((s, m) => s + split[m], 0);
  const biggest = others.reduce((a, b) => (split[b] > split[a] ? b : a));
  split[biggest] += diff;
  return split;
}

$("#mealSliders").addEventListener("input", (e) => {
  const meal = e.target.dataset.meal;
  if (!meal) return;
  state.profile.mealSplit = setMealShare(meal, Number(e.target.value));
  saveState();
  render();
  // Update the other sliders without rebuilding the one being dragged
  for (const input of $$("#mealSliders input")) {
    const m = input.dataset.meal;
    const v = state.profile.mealSplit[m];
    if (m !== meal) input.value = v;
    input.nextElementSibling.innerHTML = `<b>${v} %</b> · ${round10((state.goals.kcal * v) / 100)} kcal`;
  }
});
$("#mealSliders").addEventListener("change", renderMealPlan); // when you let go: refresh preset buttons

$("#mealPresets").addEventListener("click", (e) => {
  const b = e.target.closest("[data-preset]");
  if (!b) return;
  state.profile.mealSplit = { ...MEAL_PRESETS[b.dataset.preset].split };
  saveState();
  render();
  renderMealPlan();
  toast(`Meal plan: ${MEAL_PRESETS[b.dataset.preset].label}`);
});

$("#redistribute").addEventListener("change", (e) => {
  state.profile.redistribute = e.target.checked;
  saveState();
  render();
});

// Goal changes (weight, profile) change the kcal shown next to each slider
$("#profileForm").addEventListener("change", () => setTimeout(renderMealPlan));

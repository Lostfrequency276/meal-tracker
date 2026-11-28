/* =====================================================================
   Weight tracking + calorie / macro calculator
   Uses helpers and `state` from app.js ($, $$, round, toast, saveState, render, todayISO …)
   ===================================================================== */

const KCAL_PER_KG = 7700; // roughly the energy stored in 1 kg of body fat

const PACES = {
  lose: [
    { v: 0.25, label: "Slow – 0.25 kg per week" },
    { v: 0.5, label: "Recommended – 0.5 kg per week" },
    { v: 0.75, label: "Fast – 0.75 kg per week" },
    { v: 1, label: "Very fast – 1 kg per week" },
  ],
  gain: [
    { v: 0.25, label: "Lean bulk – 0.25 kg per week (recommended)" },
    { v: 0.5, label: "Faster – 0.5 kg per week (more fat gain)" },
  ],
};

// Protein in grams per kg of body weight, based on sports-nutrition research
// (e.g. ISSN position stand; Morton et al. 2018 meta-analysis).
const PROTEIN = {
  lose: { perKg: 2.0, range: "1.6–2.4", why: "A higher intake helps you keep muscle while eating less." },
  maintain: { perKg: 1.6, range: "1.2–2.0", why: "Enough to keep your muscle and recover from training." },
  gain: { perKg: 1.8, range: "1.6–2.2", why: "Gains in muscle level off above ~1.6 g/kg, so 1.8 gives a safety margin." },
};

/* ---------------------------------------------------------------------
   Weight helpers
--------------------------------------------------------------------- */
const sortedWeights = () => [...state.weights].sort((a, b) => a.date.localeCompare(b.date));

function latestWeight() {
  const w = sortedWeights();
  return w.length ? w[w.length - 1].kg : null;
}

/* ---------------------------------------------------------------------
   The calculator
   1. BMR  (Mifflin–St Jeor): calories your body burns at complete rest
   2. TDEE = BMR × activity factor: calories you burn on a normal day
   3. Target = TDEE ± (pace × 7700 kcal / 7 days)
   4. Protein from body weight, fat ≈ 25 % of calories, carbs = the rest
--------------------------------------------------------------------- */
function calculatePlan(profile, weight) {
  const { sex, age, height, activity, goal } = profile;
  const pace = goal === "maintain" ? 0 : profile.pace;

  const bmr = 10 * weight + 6.25 * height - 5 * age + (sex === "male" ? 5 : -161);
  const tdee = bmr * activity;
  const dailyChange = (pace * KCAL_PER_KG) / 7;
  let kcal = goal === "lose" ? tdee - dailyChange : goal === "gain" ? tdee + dailyChange : tdee;

  const warnings = [];
  const floor = sex === "male" ? 1500 : 1200;
  if (kcal < floor) {
    kcal = floor;
    warnings.push(`Your target was raised to ${floor} kcal – eating less than that makes it hard to get enough nutrients. Choose a slower pace or add more activity.`);
  } else if (goal === "lose" && dailyChange > tdee * 0.25) {
    warnings.push("This is an aggressive deficit (more than 25 % below what you burn). A slower pace is easier to stick to and protects your muscle.");
  }
  if (age < 18) {
    warnings.push("You're still growing, so these formulas (made for adults) are only estimates. Please don't diet hard without talking to a doctor – fuelling growth and sport matters more right now.");
  }

  // Protein: for very heavy people use the weight at BMI 25 so the number isn't unrealistically high
  const bmi = weight / (height / 100) ** 2;
  const proteinWeight = bmi > 30 ? 25 * (height / 100) ** 2 : weight;
  const protein = PROTEIN[goal].perKg * proteinWeight;

  // Fat: 25 % of calories, but never below 0.6 g per kg (needed for hormones)
  const fat = Math.max((kcal * 0.25) / 9, 0.6 * weight);

  // Carbs: whatever calories are left
  const carbs = Math.max((kcal - protein * 4 - fat * 9) / 4, 0);

  return {
    bmr, tdee, kcal, protein, fat, carbs, bmi, proteinWeight, dailyChange, pace, warnings,
  };
}

/** If automatic goals are on, overwrite the diary goals with the calculated plan. */
function recalcGoals() {
  const w = latestWeight();
  if (!state.profile.autoGoals || w == null) return null;
  const p = calculatePlan(state.profile, w);
  state.goals = {
    kcal: Math.round(p.kcal / 10) * 10,
    protein: Math.round(p.protein),
    carbs: Math.round(p.carbs),
    fat: Math.round(p.fat),
  };
  return p;
}

/* ---------------------------------------------------------------------
   Weight view
--------------------------------------------------------------------- */
let chartDays = 30;

function fmtDiff(d) {
  if (Math.abs(d) < 0.05) return "±0";
  return (d > 0 ? "+" : "−") + Math.abs(d).toFixed(1);
}

function renderWeight() {
  if (!$("#weightDate").value) $("#weightDate").value = todayISO();
  const list = sortedWeights();
  const current = latestWeight();
  const target = state.profile.targetWeight;

  $("#wCurrent").textContent = current != null ? `${current.toFixed(1)} kg` : "–";
  const change = list.length > 1 ? current - list[0].kg : null;
  const chEl = $("#wChange");
  chEl.textContent = change != null ? `${fmtDiff(change)} kg` : "–";
  chEl.className = change == null || Math.abs(change) < 0.05 ? "" : change < 0 ? "down" : "up";
  $("#wTarget").textContent = target ? `${Number(target).toFixed(1)} kg` : "–";
  $("#wEta").innerHTML = etaText(current, target);

  renderChart(list, target);

  $("#weightHistory").innerHTML = list.length
    ? list.map((w, i) => ({ ...w, diff: i ? w.kg - list[i - 1].kg : null })).reverse()
        .map((w) => `<li>
            <span class="h-date">${new Date(w.date + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</span>
            <span class="h-diff muted">${w.diff == null ? "" : fmtDiff(w.diff)}</span>
            <span class="h-kg">${w.kg.toFixed(1)} kg</span>
            <button class="del" data-date="${w.date}" aria-label="Delete">✕</button>
          </li>`).join("")
    : `<li class="muted">No entries yet – log your first weight above.</li>`;
}

function etaText(current, target) {
  const { goal, pace } = state.profile;
  if (current == null) return "Log your weight to see your progress.";
  if (!target) return `Set a target weight in the <b>Goals</b> tab to see when you'll reach it.`;
  const diff = target - current;
  if (Math.abs(diff) < 0.3) return "🎉 You've reached your target weight!";
  const wantsDown = diff < 0;
  if (goal === "maintain" || (wantsDown && goal !== "lose") || (!wantsDown && goal !== "gain")) {
    return `Your target is ${Math.abs(diff).toFixed(1)} kg ${wantsDown ? "below" : "above"} you – pick “${wantsDown ? "Lose fat" : "Build muscle"}” in Goals to work towards it.`;
  }
  const weeks = Math.abs(diff) / pace;
  const date = new Date();
  date.setDate(date.getDate() + Math.round(weeks * 7));
  return `At ${pace} kg/week you'll reach ${Number(target).toFixed(1)} kg in about <b>${Math.ceil(weeks)} weeks</b> (${date.toLocaleDateString(undefined, { month: "long", year: "numeric" })}).`;
}

/** Simple line chart drawn as SVG. */
function renderChart(all, target) {
  const box = $("#weightChart");
  let pts = all;
  if (chartDays > 0) {
    const from = shiftDate(todayISO(), -chartDays);
    pts = all.filter((w) => w.date >= from);
  }
  if (pts.length < 2) {
    box.innerHTML = `<div class="empty">${all.length < 2 ? "Log at least two weights to see a chart." : "Not enough entries in this time range."}</div>`;
    return;
  }

  const W = 340, H = 190, L = 36, R = 10, T = 12, B = 24;
  const t = (d) => new Date(d + "T12:00:00").getTime();
  const x0 = t(pts[0].date), x1 = t(pts[pts.length - 1].date);
  const kgs = pts.map((p) => p.kg);
  let lo = Math.min(...kgs), hi = Math.max(...kgs);
  const showTarget = target && Math.abs(target - (lo + hi) / 2) < 15;
  if (showTarget) { lo = Math.min(lo, target); hi = Math.max(hi, target); }
  const pad = Math.max((hi - lo) * 0.15, 0.5);
  lo -= pad; hi += pad;

  const X = (d) => L + ((t(d) - x0) / (x1 - x0 || 1)) * (W - L - R);
  const Y = (kg) => T + (1 - (kg - lo) / (hi - lo)) * (H - T - B);

  const grid = [0, 0.5, 1].map((f) => {
    const kg = lo + f * (hi - lo);
    return `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(kg)}" y2="${Y(kg)}"/>
            <text class="axis" x="${L - 6}" y="${Y(kg) + 3}" text-anchor="end">${kg.toFixed(1)}</text>`;
  }).join("");
  const line = pts.map((p) => `${X(p.date).toFixed(1)},${Y(p.kg).toFixed(1)}`).join(" ");
  const area = `${X(pts[0].date)},${H - B} ${line} ${X(pts[pts.length - 1].date)},${H - B}`;
  const dots = pts.length <= 40 ? pts.map((p) => `<circle class="dot" cx="${X(p.date)}" cy="${Y(p.kg)}" r="3"><title>${p.date}: ${p.kg} kg</title></circle>`).join("") : "";
  const label = (d) => new Date(d + "T12:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short" });
  const tgt = showTarget
    ? `<line class="target" x1="${L}" x2="${W - R}" y1="${Y(target)}" y2="${Y(target)}"/>
       <text class="target-label" x="${W - R}" y="${Y(target) - 4}" text-anchor="end">Target ${target} kg</text>`
    : "";

  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Weight chart">
      ${grid}${tgt}
      <polygon class="area" points="${area}"/>
      <polyline class="line" points="${line}"/>
      ${dots}
      <text class="axis" x="${L}" y="${H - 6}">${label(pts[0].date)}</text>
      <text class="axis" x="${W - R}" y="${H - 6}" text-anchor="end">${label(pts[pts.length - 1].date)}</text>
    </svg>`;
}

$("#rangeTabs").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  chartDays = Number(b.dataset.days);
  $$("#rangeTabs button").forEach((x) => x.classList.toggle("active", x === b));
  renderWeight();
});

function afterWeightChange(msg) {
  const before = state.goals.kcal;
  recalcGoals();
  saveState();
  render();
  renderWeight();
  const after = state.goals.kcal;
  toast(state.profile.autoGoals && before !== after ? `${msg} · new goal ${after} kcal` : msg);
}

$("#weightForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const date = $("#weightDate").value;
  const kg = round(Number($("#weightKg").value), 1);
  if (!date || !(kg > 0)) return;
  // One entry per day: replace if it exists
  state.weights = state.weights.filter((w) => w.date !== date).concat({ date, kg });
  $("#weightKg").value = "";
  afterWeightChange(`Saved ${kg} kg`);
});

$("#weightHistory").addEventListener("click", (e) => {
  const b = e.target.closest(".del");
  if (!b) return;
  state.weights = state.weights.filter((w) => w.date !== b.dataset.date);
  afterWeightChange("Entry deleted");
});

/* ---------------------------------------------------------------------
   Goals view
--------------------------------------------------------------------- */
const profileForm = $("#profileForm");
const goalsForm = $("#goalsForm");

function fillPaceOptions(goal, pace) {
  const opts = PACES[goal] || [];
  $("#paceWrap").hidden = !opts.length;
  const sel = profileForm.elements.pace;
  sel.innerHTML = opts.map((o) => `<option value="${o.v}">${o.label}</option>`).join("");
  if (opts.length) {
    const valid = opts.some((o) => o.v === pace);
    sel.value = String(valid ? pace : goal === "lose" ? 0.5 : 0.25);
  }
}

function renderGoals() {
  const p = state.profile;
  const f = profileForm.elements;
  f.sex.value = p.sex;
  f.age.value = p.age;
  f.height.value = p.height;
  f.targetWeight.value = p.targetWeight ?? "";
  f.activity.value = String(p.activity);
  f.goal.value = p.goal;
  fillPaceOptions(p.goal, p.pace);

  $("#autoGoals").checked = p.autoGoals;
  goalsForm.hidden = p.autoGoals;
  for (const [k, v] of Object.entries(state.goals)) goalsForm.elements[k].value = v;
  updateGoalsCheck();
  renderPlan();
}

function renderPlan() {
  const w = latestWeight();
  $("#noWeightHint").hidden = w != null;
  $("#planCard").hidden = w == null;
  if (w == null) return;

  const p = state.profile;
  const plan = calculatePlan(p, w);
  const kcal = Math.round(plan.kcal / 10) * 10;
  $("#planKcal").textContent = kcal.toLocaleString();
  $("#planProtein").textContent = Math.round(plan.protein) + " g";
  $("#planCarbs").textContent = Math.round(plan.carbs) + " g";
  $("#planFat").textContent = Math.round(plan.fat) + " g";
  $("#planProteinNote").textContent = `${PROTEIN[p.goal].perKg} g per kg`;
  $("#planCarbsNote").textContent = `${round((plan.carbs * 4 / plan.kcal) * 100)} % of kcal`;
  $("#planFatNote").textContent = `${round((plan.fat * 9 / plan.kcal) * 100)} % of kcal`;

  const adj = p.goal === "lose" ? `− ${round(plan.dailyChange)} kcal` : p.goal === "gain" ? `+ ${round(plan.dailyChange)} kcal` : "± 0 kcal";
  const adjWhy = p.goal === "maintain"
    ? "To keep your weight, you eat what you burn."
    : `1 kg of body weight ≈ ${KCAL_PER_KG} kcal, so ${plan.pace} kg per week means ${round(plan.dailyChange)} kcal per day ${p.goal === "lose" ? "less" : "more"} than you burn.`;

  $("#planExplain").innerHTML = `
    <table>
      <tr><td>Basal metabolic rate (BMR)</td><td>${round(plan.bmr)} kcal</td></tr>
      <tr><td>× activity factor ${p.activity}</td><td>${round(plan.tdee)} kcal</td></tr>
      <tr><td>Goal adjustment</td><td>${adj}</td></tr>
      <tr><td><b>Daily target</b></td><td>${kcal} kcal</td></tr>
    </table>
    <p><b>BMR</b> is what your body burns at complete rest. It uses the Mifflin–St Jeor formula:
      10 × weight + 6.25 × height − 5 × age ${p.sex === "male" ? "+ 5" : "− 161"}.</p>
    <p><b>Activity factor</b> turns that into what you burn on a normal day (TDEE). ${adjWhy}</p>
    <p><b>Protein:</b> ${PROTEIN[p.goal].perKg} g × ${round(plan.proteinWeight, 1)} kg${plan.proteinWeight !== w ? " (weight at BMI 25, since protein needs depend on lean mass)" : ""}.
      Recommended range: ${PROTEIN[p.goal].range} g/kg. ${PROTEIN[p.goal].why}</p>
    <p><b>Fat:</b> about 25 % of calories (at least 0.6 g/kg, which your hormones need).</p>
    <p><b>Carbs:</b> fill up the remaining calories and fuel your training.</p>
    <p>Protein and carbs have 4 kcal per gram, fat has 9. These are estimates – if your weight doesn't move as planned after 2–3 weeks, adjust by 100–200 kcal.</p>`;

  const warn = $("#planWarn");
  warn.hidden = !plan.warnings.length;
  warn.innerHTML = plan.warnings.map((x) => "⚠️ " + x).join("<br><br>");
}

// Any change in the profile form: save it, recalculate, update everything
profileForm.addEventListener("change", (e) => {
  const fd = new FormData(profileForm);
  const goal = fd.get("goal");
  if (e.target.name === "goal") fillPaceOptions(goal, null); // new goal -> its recommended pace
  state.profile = {
    ...state.profile,
    sex: fd.get("sex"),
    age: Number(fd.get("age")) || state.profile.age,
    height: Number(fd.get("height")) || state.profile.height,
    targetWeight: Number(fd.get("targetWeight")) || null,
    activity: Number(fd.get("activity")),
    goal,
    pace: Number(profileForm.elements.pace.value) || state.profile.pace,
  };
  recalcGoals();
  saveState();
  render();
  renderPlan();
  for (const [k, v] of Object.entries(state.goals)) goalsForm.elements[k].value = v;
});

$("#autoGoals").addEventListener("change", (e) => {
  state.profile.autoGoals = e.target.checked;
  if (e.target.checked) {
    if (recalcGoals()) toast("Goals now follow your plan");
    else toast("Log your weight first to calculate goals");
  }
  saveState();
  render();
  renderGoals();
});

function updateGoalsCheck() {
  const fd = new FormData(goalsForm);
  const fromMacros = (Number(fd.get("protein")) || 0) * 4 + (Number(fd.get("carbs")) || 0) * 4 + (Number(fd.get("fat")) || 0) * 9;
  $("#goalsCheck").textContent = `Your macros add up to ${round(fromMacros)} kcal (protein & carbs 4 kcal/g, fat 9 kcal/g).`;
}
goalsForm.addEventListener("input", updateGoalsCheck);
goalsForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const fd = new FormData(goalsForm);
  state.goals = Object.fromEntries(["kcal", "protein", "carbs", "fat"].map((k) => [k, Number(fd.get(k)) || 0]));
  saveState();
  render();
  toast("Goals saved");
});

// The app is started at the end of exercise.js, the last script that loads.

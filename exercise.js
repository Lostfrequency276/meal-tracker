/* =====================================================================
   Workouts: Strava sync (your Amazfit → Zepp app → Strava → here)
   and manually added workouts.
   Uses helpers and `state` from app.js and goals.js.
   ===================================================================== */

// Strava sport types we know, with an icon and a MET value.
// MET = how many times more energy than sitting still (Compendium of Physical Activities).
const WORKOUT_TYPES = {
  Run: { label: "Run", icon: "🏃", met: 9.8 },
  TrailRun: { label: "Trail run", icon: "🏃", met: 10 },
  Walk: { label: "Walk", icon: "🚶", met: 3.5 },
  Hike: { label: "Hike", icon: "🥾", met: 6 },
  Ride: { label: "Bike ride", icon: "🚴", met: 7.5 },
  MountainBikeRide: { label: "Mountain bike", icon: "🚵", met: 8.5 },
  EBikeRide: { label: "E-bike ride", icon: "🚴", met: 4 },
  VirtualRide: { label: "Indoor cycling", icon: "🚴", met: 7 },
  Swim: { label: "Swim", icon: "🏊", met: 7 },
  WeightTraining: { label: "Strength training", icon: "🏋️", met: 5 },
  Workout: { label: "Workout", icon: "💪", met: 5 },
  HighIntensityIntervalTraining: { label: "HIIT", icon: "🔥", met: 8 },
  Crossfit: { label: "CrossFit", icon: "🔥", met: 8 },
  Yoga: { label: "Yoga", icon: "🧘", met: 2.5 },
  Pilates: { label: "Pilates", icon: "🧘", met: 3 },
  Rowing: { label: "Rowing", icon: "🚣", met: 7 },
  Elliptical: { label: "Elliptical", icon: "🏃", met: 5 },
  StairStepper: { label: "Stair stepper", icon: "🪜", met: 9 },
  Soccer: { label: "Football", icon: "⚽", met: 7 },
  Basketball: { label: "Basketball", icon: "🏀", met: 6.5 },
  Tennis: { label: "Tennis", icon: "🎾", met: 7.3 },
  Badminton: { label: "Badminton", icon: "🏸", met: 5.5 },
  AlpineSki: { label: "Skiing", icon: "⛷️", met: 6 },
  Other: { label: "Other", icon: "⏱️", met: 5 },
};
const typeInfo = (t) => WORKOUT_TYPES[t] || { ...WORKOUT_TYPES.Other, label: t || "Workout" };

const STRAVA = "https://www.strava.com";
const AUTO_SYNC_MINUTES = 10;

/* ---------------------------------------------------------------------
   Calories
--------------------------------------------------------------------- */

/** Estimate calories burned when the tracker didn't send any. */
function estimateKcal(type, minutes, km) {
  const kg = latestWeight() || 70;
  // Running costs about 1 kcal per kg of body weight per km, whatever your speed
  if ((type === "Run" || type === "TrailRun") && km > 0) return kg * km;
  // Everything else: MET × body weight × hours
  return typeInfo(type).met * kg * (minutes / 60);
}

const workoutsFor = (date) => state.exercise[date] || [];
const burnedOn = (date) => workoutsFor(date).reduce((s, w) => s + (w.kcal || 0), 0);

/** Extra calories added to the day's goal (only a share, since trackers overestimate). */
function exerciseBonus(date) {
  return burnedOn(date) * (Number(state.profile.exerciseShare) || 0);
}

/* ---------------------------------------------------------------------
   Diary card
--------------------------------------------------------------------- */
function formatTime(iso) {
  // Strava's start_date_local is local time written with a "Z", so read the digits directly
  return iso ? iso.slice(11, 16) : "";
}

function renderExerciseCard() {
  const list = [...workoutsFor(currentDate)].sort((a, b) => (a.start || "").localeCompare(b.start || ""));
  const burned = burnedOn(currentDate);
  const share = Number(state.profile.exerciseShare) || 0;
  const syncBtn = state.strava?.accessToken
    ? `<button class="sync-btn" id="diarySync" title="Sync with Strava">↻ Sync</button>` : "";

  const items = list.map((w) => {
    const info = typeInfo(w.type);
    const sub = [
      formatTime(w.start),
      `${round(w.minutes)} min`,
      w.km ? `${round(w.km, 2)} km` : "",
      w.avgHr ? `♥ ${round(w.avgHr)}` : "",
    ].filter(Boolean).join(" · ");
    return `<li class="entry" data-wid="${escapeHTML(w.id)}">
        <span class="w-icon">${info.icon}</span>
        <div class="w-main">
          <div class="entry-name">${escapeHTML(w.name || info.label)}${w.source === "strava" ? '<span class="src">STRAVA</span>' : ""}</div>
          <div class="entry-sub">${escapeHTML(sub)}${w.kcalEstimated ? " · estimated" : ""}</div>
        </div>
        <div class="entry-kcal burn">−${round(w.kcal)}</div>
      </li>`;
  }).join("");

  const note = burned && share
    ? `<li class="entry-sub" style="padding:8px 16px">+${round(burned * share)} kcal added to today's goal (${share * 100} % of ${round(burned)} burned)</li>`
    : "";

  $("#exerciseCard").innerHTML = `
    <div class="meal-head"><h3>Exercise</h3>
      <span class="head-actions">${syncBtn}<span class="muted">${round(burned)} kcal</span></span></div>
    <ul class="entries">${items}${note}</ul>
    <button class="add-food" id="addWorkoutBtn">+ Add workout</button>`;
}

$("#exerciseCard").addEventListener("click", (e) => {
  if (e.target.closest("#addWorkoutBtn")) return openWorkoutSheet(null);
  if (e.target.closest("#diarySync")) return syncStrava({ manual: true });
  const li = e.target.closest("[data-wid]");
  if (li) openWorkoutSheet(workoutsFor(currentDate).find((w) => w.id === li.dataset.wid));
});

/* ---------------------------------------------------------------------
   Add / edit workout sheet
--------------------------------------------------------------------- */
const workoutForm = $("#workoutForm");
let editingWorkout = null;
let kcalTouched = false; // did the user type calories themselves?

$("#workoutType").innerHTML = Object.entries(WORKOUT_TYPES)
  .map(([k, v]) => `<option value="${k}">${v.icon} ${v.label}</option>`).join("");

function openWorkoutSheet(w) {
  editingWorkout = w || null;
  const f = workoutForm.elements;
  const now = new Date();
  if (w && !WORKOUT_TYPES[w.type]) {
    // Unknown Strava type: add it to the list so it can be shown
    $("#workoutType").insertAdjacentHTML("beforeend", `<option value="${escapeHTML(w.type)}">${escapeHTML(w.type)}</option>`);
  }
  f.type.value = w?.type || "Run";
  f.time.value = w ? formatTime(w.start) : now.toTimeString().slice(0, 5);
  f.minutes.value = w ? round(w.minutes) : 30;
  f.km.value = w?.km ? round(w.km, 2) : "";
  f.kcal.value = w ? round(w.kcal) : "";
  kcalTouched = !!w && !w.kcalEstimated;
  $("#workoutTitle").textContent = w ? w.name || typeInfo(w.type).label : "Add workout";
  $("#saveWorkout").textContent = w ? "Save" : "Add";
  $("#deleteWorkout").hidden = !w;
  updateWorkoutEstimate();
  openSheet("#workoutSheet");
}

function updateWorkoutEstimate() {
  const f = workoutForm.elements;
  const est = estimateKcal(f.type.value, Number(f.minutes.value) || 0, Number(f.km.value) || 0);
  if (!kcalTouched) f.kcal.value = round(est);
  const from = editingWorkout?.source === "strava" && !editingWorkout.kcalEstimated ? "Calories from your tracker. " : "";
  $("#workoutEstimate").textContent = `${from}Estimate for ${latestWeight() || 70} kg body weight: ${round(est)} kcal.`;
}
workoutForm.addEventListener("input", (e) => {
  if (e.target.name === "kcal") kcalTouched = e.target.value !== "";
  updateWorkoutEstimate();
});

workoutForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const f = workoutForm.elements;
  const minutes = Number(f.minutes.value);
  const km = Number(f.km.value) || 0;
  const kcal = f.kcal.value !== "" ? Number(f.kcal.value) : estimateKcal(f.type.value, minutes, km);
  const data = {
    type: f.type.value,
    start: `${currentDate}T${f.time.value}:00`,
    minutes, km, kcal,
    kcalEstimated: !kcalTouched,
  };
  if (editingWorkout) {
    Object.assign(editingWorkout, data);
  } else {
    (state.exercise[currentDate] ||= []).push({ id: "manual-" + uid(), source: "manual", name: typeInfo(data.type).label, ...data });
  }
  saveState();
  render();
  closeSheet("#workoutSheet");
  toast(editingWorkout ? "Workout saved" : "Workout added");
});

$("#deleteWorkout").addEventListener("click", () => {
  const w = editingWorkout;
  state.exercise[currentDate] = workoutsFor(currentDate).filter((x) => x.id !== w.id);
  // Remember deleted Strava workouts so the next sync doesn't add them again
  if (w.stravaId) state.hiddenWorkouts.push(w.stravaId);
  saveState();
  render();
  closeSheet("#workoutSheet");
  toast("Workout deleted");
});

/* ---------------------------------------------------------------------
   Strava connection (OAuth 2.0)
   1. Send the user to Strava's login page with our Client ID
   2. Strava sends them back here with ?code=…
   3. Swap the code for an access token (+ refresh token)
   4. Use the token to read activities; refresh it when it expires (every 6 h)
--------------------------------------------------------------------- */
const redirectUri = () => location.origin + location.pathname;

$("#stravaForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  state.strava = { clientId: fd.get("clientId").trim(), clientSecret: fd.get("clientSecret").trim() };
  saveState();
  const url = new URL(STRAVA + "/oauth/authorize");
  url.search = new URLSearchParams({
    client_id: state.strava.clientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    approval_prompt: "auto",
    scope: "activity:read_all",
    state: "mealtracker",
  });
  location.href = url.toString();
});

async function tokenRequest(params) {
  const res = await fetch(STRAVA + "/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: state.strava.clientId, client_secret: state.strava.clientSecret, ...params }),
  });
  if (!res.ok) throw new Error("Strava login failed (" + res.status + ")");
  const t = await res.json();
  Object.assign(state.strava, {
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    expiresAt: t.expires_at, // seconds since 1970
  });
  if (t.athlete) state.strava.athlete = t.athlete.firstname || "";
  saveState();
}

/** Called on page load: are we coming back from Strava's login page? */
async function handleStravaRedirect() {
  const params = new URLSearchParams(location.search);
  if (params.get("state") !== "mealtracker") return false;
  history.replaceState(null, "", redirectUri()); // remove ?code=… from the address bar
  showView("goals");
  if (params.get("error") || !params.get("code")) {
    toast("Strava connection cancelled");
    return true;
  }
  if (!params.get("scope")?.includes("activity:read")) {
    toast("Please allow access to your activities");
    return true;
  }
  try {
    await tokenRequest({ code: params.get("code"), grant_type: "authorization_code" });
    toast(`Connected to Strava${state.strava.athlete ? " as " + state.strava.athlete : ""}`);
    renderWorkoutSettings();
    await syncStrava({ manual: true });
  } catch (err) {
    console.warn(err);
    toast("Couldn't connect – check your Client ID and Secret");
    state.strava.accessToken = null;
    saveState();
    renderWorkoutSettings();
  }
  return true;
}

async function getAccessToken() {
  const s = state.strava;
  if (!s?.refreshToken) throw new Error("not connected");
  if (Date.now() / 1000 > s.expiresAt - 60) {
    await tokenRequest({ refresh_token: s.refreshToken, grant_type: "refresh_token" });
  }
  return state.strava.accessToken;
}

async function stravaGet(path) {
  const token = await getAccessToken();
  const res = await fetch(STRAVA + "/api/v3" + path, { headers: { Authorization: "Bearer " + token } });
  if (res.status === 429) throw new Error("rate-limit");
  if (res.status === 401) throw new Error("unauthorized");
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
}

/* ---------------------------------------------------------------------
   Sync: download new activities and add them to the right day
--------------------------------------------------------------------- */
let syncing = false;

async function syncStrava({ manual = false } = {}) {
  if (syncing || !state.strava?.accessToken) return;
  syncing = true;
  if (manual) toast("Syncing with Strava…");
  try {
    // First sync: last 30 days. After that: since the last sync (minus 2 days, in case uploads were late)
    const since = state.strava.lastSync
      ? state.strava.lastSync / 1000 - 2 * 86400
      : Date.now() / 1000 - 30 * 86400;

    let activities = [];
    for (let page = 1; page <= 5; page++) {
      const batch = await stravaGet(`/athlete/activities?after=${Math.floor(since)}&per_page=100&page=${page}`);
      activities = activities.concat(batch);
      if (batch.length < 100) break;
    }

    const known = new Set(Object.values(state.exercise).flat().map((w) => w.stravaId).filter(Boolean));
    const hidden = new Set(state.hiddenWorkouts);
    let added = 0;
    let detailCalls = 0;

    for (const a of activities) {
      if (known.has(a.id) || hidden.has(a.id)) continue;
      const type = a.sport_type || a.type;
      const minutes = (a.moving_time || a.elapsed_time || 0) / 60;
      const km = (a.distance || 0) / 1000;

      // The activity list doesn't include calories, so ask for the details
      // (limited per sync to respect Strava's rate limit of 100 requests / 15 min)
      let kcal = null;
      if (detailCalls < 40) {
        detailCalls++;
        try { kcal = (await stravaGet(`/activities/${a.id}`)).calories || null; } catch (err) {
          if (err.message === "rate-limit") detailCalls = Infinity;
        }
      }
      if (!kcal && a.kilojoules) kcal = a.kilojoules; // cycling power: kJ of work ≈ kcal burned

      const date = a.start_date_local.slice(0, 10);
      (state.exercise[date] ||= []).push({
        id: "strava-" + a.id,
        stravaId: a.id,
        source: "strava",
        name: a.name,
        type,
        start: a.start_date_local.slice(0, 19),
        minutes,
        km,
        kcal: kcal || estimateKcal(type, minutes, km),
        kcalEstimated: !kcal,
        avgHr: a.average_heartrate || null,
      });
      added++;
    }

    state.strava.lastSync = Date.now();
    saveState();
    render();
    renderWorkoutSettings();
    if (manual || added) toast(added ? `${added} new workout${added > 1 ? "s" : ""} from Strava` : "Everything is up to date");
  } catch (err) {
    console.warn(err);
    if (err.message === "rate-limit") toast("Strava says: too many requests. Try again in 15 minutes.");
    else if (err.message === "unauthorized" || err.message.startsWith("Strava login")) {
      toast("Strava access expired – please connect again");
      state.strava.accessToken = null;
      saveState();
      renderWorkoutSettings();
    } else if (manual) toast("Sync failed – check your internet connection");
  } finally {
    syncing = false;
  }
}

function autoSync() {
  const s = state.strava;
  if (s?.accessToken && Date.now() - (s.lastSync || 0) > AUTO_SYNC_MINUTES * 60000) syncStrava();
}
// Sync whenever you come back to the app (e.g. after a run)
document.addEventListener("visibilitychange", () => { if (!document.hidden) autoSync(); });

$("#stravaSync").addEventListener("click", () => syncStrava({ manual: true }));
$("#stravaDisconnect").addEventListener("click", async () => {
  if (!confirm("Disconnect Strava? Workouts already synced will stay in your diary.")) return;
  try {
    await fetch(STRAVA + "/oauth/deauthorize", { method: "POST", headers: { Authorization: "Bearer " + state.strava.accessToken } });
  } catch {}
  state.strava = { clientId: state.strava.clientId }; // keep the Client ID so reconnecting is easier
  saveState();
  render();
  renderWorkoutSettings();
  toast("Strava disconnected");
});

/* ---------------------------------------------------------------------
   Workout settings (in the Goals tab)
--------------------------------------------------------------------- */
function renderWorkoutSettings() {
  const share = Number(state.profile.exerciseShare) || 0;
  $("#exerciseShare").value = String(share);

  // Warn about counting training twice
  const warn = $("#doubleCountWarn");
  const activityLabel = $("#profileForm").elements.activity.selectedOptions[0]?.text.split(" – ")[0];
  warn.hidden = !(share > 0 && state.profile.activity >= 1.55);
  warn.innerHTML = `⚠️ Your activity level (“${activityLabel}”) already includes your training, and workouts are now added on top – that counts them twice.
    Set the activity level above to <b>Sedentary</b> or <b>Lightly active</b> (your day without workouts), or turn this off.`;

  const s = state.strava;
  const connected = !!s?.accessToken;
  $("#stravaConnected").hidden = !connected;
  $("#stravaSetup").hidden = connected;
  $("#stravaStatus").textContent = connected
    ? `Connected${s.athlete ? " as " + s.athlete : ""}${s.lastSync ? " · synced " + new Date(s.lastSync).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : ""}`
    : "Not connected";
  $("#callbackDomain").textContent = location.hostname || "localhost";
  if (s?.clientId) $("#stravaForm").elements.clientId.value = s.clientId;
}

$("#exerciseShare").addEventListener("change", (e) => {
  state.profile.exerciseShare = Number(e.target.value);
  saveState();
  render();
  renderWorkoutSettings();
});
// Activity level changes affect the double-count warning
$("#profileForm").addEventListener("change", () => setTimeout(renderWorkoutSettings));

/* ---------------------------------------------------------------------
   Start the app
--------------------------------------------------------------------- */
recalcGoals();
render();
showView("diary");
handleStravaRedirect().then((wasRedirect) => { if (!wasRedirect) autoSync(); });

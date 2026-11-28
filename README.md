# Meal Tracker

A free calorie and macro tracker in the style of MyFitnessPal. Scan a product's barcode and the
calories, protein, carbs and fat are filled in automatically.

## Features
- **Barcode scanning** with the phone camera (EAN-13, EAN-8, UPC)
- **Automatic nutrition lookup** from [Open Food Facts](https://world.openfoodfacts.org), a free, open food database
- **Search** foods by name, **recent foods** for quick re-adding, and **custom foods** for things without a barcode
- Amount in grams or servings, with macros recalculated live
- Diary split into Breakfast / Lunch / Dinner / Snacks, with a day-by-day view
- Daily goals for calories and macros, shown as a progress ring and bars
- **Calories per meal**: the daily goal is split across breakfast, lunch, dinner and snacks (adjustable with sliders or presets like "No breakfast"). If you skip a meal, its calories move to the others that day
- **Weight tracking** with a progress chart, history and an estimate of when you'll reach your target weight
- **Calorie & macro calculator** for losing fat, maintaining or building muscle. Goals update automatically each time you log your weight (or set them by hand)
- **Workouts from your fitness tracker** via Strava (e.g. Amazfit → Zepp app → Strava → Meal Tracker), synced automatically when you open the app, plus manually added workouts with calorie estimates. Part of the burned calories is added to that day's goal
- Data is saved in the browser (localStorage); export/import as a JSON backup
- Works offline for the diary; can be added to the home screen

## Files
| File | Purpose |
|------|---------|
| `index.html` | Page layout: summary, meals, and the pop-up sheets |
| `style.css` | Styling (supports light and dark mode) |
| `app.js` | Diary logic: storage, scanner, API calls, food calculations, rendering |
| `goals.js` | Weight log, chart, and the calorie/macro calculator |
| `meals.js` | Meal plan: calorie target per meal, skipped-meal redistribution, sliders |
| `exercise.js` | Workouts: Strava login (OAuth) and sync, manual workouts, calorie estimates |
| `manifest.json`, `icon.svg` | Lets you install it on your phone's home screen |

## How it works
1. The scanner (`html5-qrcode` library) reads the barcode number from the camera.
2. The app calls `https://world.openfoodfacts.org/api/v2/product/<barcode>.json`.
3. The response has nutrition **per 100 g**. Macros for your portion are `value_per_100g × grams / 100`.
4. The entry is saved to that day's diary in `localStorage`.

## How the goals are calculated
1. **BMR** (calories burned at rest), Mifflin–St Jeor formula:
   `10 × kg + 6.25 × cm − 5 × age + 5` (men) or `− 161` (women)
2. **TDEE** (calories burned per day) = BMR × activity factor (1.2 – 1.9)
3. **Target** = TDEE − deficit (lose) or + surplus (gain). 1 kg ≈ 7700 kcal, so 0.5 kg/week = 550 kcal/day.
   The target never drops below 1500 kcal (men) or 1200 kcal (women).
4. **Protein** per kg of body weight: 2.0 g (lose, to keep muscle), 1.6 g (maintain), 1.8 g (build muscle)
5. **Fat** ≈ 25 % of calories (at least 0.6 g/kg); **carbs** fill up the rest.

## Workouts and Strava
Amazfit has no public API, but the Zepp app can upload every workout to Strava, which does have a free API.
1. Zepp app → Profile → Add accounts → Strava.
2. Create an API app at https://www.strava.com/settings/api. Set *Authorization Callback Domain* to
   `localhost` (or your GitHub Pages domain, e.g. `username.github.io`).
3. In the Meal Tracker: Goals tab → Workouts → paste Client ID and Client Secret → Connect.

The app logs in with OAuth 2.0, then calls `GET /athlete/activities` and `GET /activities/{id}` (for calories).
If there are no calories, it estimates them: running ≈ 1 kcal × kg × km, other sports = MET × kg × hours.
Only a share of workout calories (default 50 %) is added to the day's goal, because trackers tend to overestimate.
If you count workouts this way, set your activity level to *Sedentary* or *Lightly active* so training isn't counted twice.

## Running it
On your computer:
```bash
python3 -m http.server 8000
```
Then open http://localhost:8000.

**On your phone:** browsers only allow camera access over HTTPS, so the easiest way is to host it for free
on GitHub Pages: create a repository, upload these files, then go to *Settings → Pages* and choose the
`main` branch. Open the `https://<username>.github.io/<repo>/` link on your phone and use
*Share → Add to Home Screen*.

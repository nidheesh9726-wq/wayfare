# Wayfare

A personal travel planner that lives on your Android phone and works offline.

- **Trips**: a page for each day, with timed plans and map links.
- **Restaurants**: a photo of the front, must-try dishes, your order list, food photos, tags, rating, visited.
- **Chain restaurants**: one restaurant (dishes, food photos, notes) with several branches, each with its own location and front photos. Every branch is its own pin on the map, the closest branch counts in Nearby and Nearest to me, and a day plan remembers which branch you're going to.
- **Search and sort** by name, dish, city, cuisine, trip, rating.
- **Share from Google Maps** straight into a new restaurant.
- **Spending**: note any expense for a trip (date, amount, currency, type, what for), optionally linked to a saved restaurant or place. Daily and trip totals in local money and rupees, a budget bar and a CSV export.
- **Backup** everything (photos included) to one file.

All your data is stored only on your phone. This repository holds just the app's code.

## Install on your phone
1. Open https://nidheesh9726-wq.github.io/wayfare/ in Chrome on Android.
2. Tap ⋮ → **Install app** (or **Add to Home screen**).

## Updating the app
After changing files, bump `VERSION` in `sw.js` so phones pick up the new version.

![Restaurant page](screenshots/detail.png)

![Spending page](screenshots/spending.png)

![Branches of a chain restaurant](screenshots/branches.png)

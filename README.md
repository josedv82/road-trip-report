# Road Trip Report

Pick an NBA team and see what the next stretch of schedule asks of
them: games, travel distance, time-zone shifts, rest days, and the
pinch points where those stack up.

**Live:** https://josedv82.github.io/road-trip-report/

Links are shareable — `?team=BOS&from=2027-01-05&days=21` opens that
exact report. There is a league-context view that ranks the stretch
against all 30 teams, and an earliest-sleep estimate per game
(assumptions printed on the page).

## How it works

Three pieces, each in its own repo:

1. [airball](https://github.com/josedv82/airball) — an R package that
   turns the NBA schedule into travel, rest and density metrics, one
   row per team-game.
2. [airball_api](https://github.com/josedv82/airball_api) — serves
   those metrics over HTTP. This report fetches
   `GET /v1/teams/<team>/road-trip` from it.
3. This repo — a static page that validates and renders the payload.
   No build step, no framework.

Schedule and load only. The report describes the demand the schedule
creates; it does not predict results.

## Reading the numbers

- **Travel** is venue-to-venue great-circle distance. It is a load
  proxy, not a flight itinerary.
- **Rest** is calendar days off before the game. A back-to-back is 0.
- **Pinch points** are simple thresholds (back-to-back, 3-in-4,
  4-in-6, long-haul leg, eastward shift, rest disadvantage, high
  altitude), flagged so they are easy to spot, not prescriptions.
- **Unknown stays unknown.** Missing values show as a dash with a
  reason, never as zero. Totals that would be partial are marked
  incomplete.
- The map uses Natural Earth outlines (public domain), simplified.
  Fine at this scale, not navigational.

## Run it locally

Open `index.html` in a browser, keeping the JS files next to it.
Default mode fetches the live API; there is also a clearly labelled
sample mode, and file/URL modes for airball exports.

Tests (Node, no dependencies):

```sh
node --test
```

## Files

| File | Purpose |
|---|---|
| `index.html` | The report page. Renders adapter output only. |
| `adapter.js` | Validation and shaping of API payloads and airball exports. |
| `glance.js` | Compact projection: summary, top pinch points, next game. |
| `sample-data.js` | Fictionalised sample rows, banner-labelled in the UI. |
| `tests/` | Node tests for the adapter and glance projection. |

Icons are [Lucide](https://lucide.dev) (ISC licence), embedded inline.

## Licence

MIT. See [LICENSE](LICENSE).

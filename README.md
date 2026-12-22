# Road Trip Report

Pick a team, see what the next two weeks look like. Games, kilometres
flown, time zones crossed, rest days, and the nights where it all
stacks up.

Live here: https://josedv82.github.io/road-trip-report/

Links are shareable. `?team=BOS&from=2027-01-05&days=21` opens that
exact report, so you can send someone the stretch you're talking
about instead of describing it. The league context loads with the
report: every team's stretch plotted on the same scale, so you can
see where this one sits instead of arguing from a single number.
Before-and-after bars do the same for the windows either side.

Every player who has appeared for the team this season is in the
table: games, minutes, back-to-backs played, minimum rest, and
travel between venues where he actually played. Sort it however you
like, tick up to four players and they get compared side by side.
Add `&players=<id>,<id>` to the link and it opens on that comparison.

The detailed game-by-game table and the method notes are folded away
at the bottom. The print button gives you a clean A4 version.

## How it works

Three repos, one idea:

- [airball](https://github.com/josedv82/airball) does the maths. It's
  an R package that turns the schedule into travel, rest and density
  numbers, one row per team-game.
- [airball_api](https://github.com/josedv82/airball_api) serves those
  numbers over HTTP.
- This repo is just a page. It fetches the API, checks the data looks
  right, and draws it. No build step, no framework. I like it that
  way.

One thing it deliberately doesn't do: predict anything. No win
probability, no injury risk score. It describes what the schedule
asks. What you do with that is your call.

## Reading the numbers

- Travel is arena-to-arena distance, straight line. Real flights
  aren't straight lines and teams don't always fly when you'd expect,
  so treat it as a load estimate, not an itinerary.
- Rest is days off before the game. Back-to-back is 0. Simple.
- Pinch points are just thresholds — back-to-back, 3-in-4, 4-in-6,
  a long-haul leg, a big eastward shift, less rest than the opponent,
  altitude. Flagged so you can spot them. They're not warnings and
  they're definitely not prescriptions.
- The earliest-sleep estimate is exactly that, an estimate. The
  assumptions are printed on the page so you can disagree with them.
- Player travel comes from game logs, so it's venues where he
  played. Sitting a game doesn't mean he stayed home — players
  usually travel when inactive — so that figure understates travel
  for anyone who sat games mid-trip. Appearances and rest between
  appearances are the comparison to trust.
- If something is unknown, it shows as a dash. I'd rather show a gap
  than a made-up number. Totals that would be incomplete say so.
- The map is Natural Earth outlines, simplified. Good enough to see
  the shape of a trip. Don't navigate by it.

## Run it yourself

Clone it, open `index.html`, done. It talks to the live API by
default. There's a sample mode with made-up data (labelled as such,
loudly) and file/URL modes if you want to feed it your own airball
export.

Tests, if you're into that sort of thing:

```sh
node --test
```

## Files

| File | What it does |
|---|---|
| `index.html` | The page. Draws what the adapter hands it, nothing more. |
| `adapter.js` | Checks and shapes the data. Most of the honesty rules live here. |
| `glance.js` | The short version: headline numbers, worst pinch points, next game. |
| `sample-data.js` | Fake data for sample mode. |
| `tests/` | Node tests. No dependencies. |

Icons are [Lucide](https://lucide.dev), embedded inline.

## Licence

MIT. Use it, fork it, tell me if you find a number that looks wrong.

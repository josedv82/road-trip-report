# Player section — design and API spec (groundwork only)

Status: implemented 2026-12-22 (airball_api PR #17 + report player
section). Defaults chosen for the open questions below: picker =
anyone who appeared for the team this season; minutes included;
player_travel_km shown with the DNP caveat prominent. Standing rules apply: plain register, no
audience framing, no job/employer mention, honest nulls, no win
probability.

## What exists today

- airball `nba_player_travel(start_season, end_season, team, player,
  return_home, phase, flight_speed, cache_dir, crosswalk)`
  (`migration-2026-12-12/airball/R/NBA_player_travel.R`): team travel
  features from `nba_travel()` joined to player game logs from hoopR
  (`load_nba_stats_player_game_logs`, Suggests only). One row per
  player-game. Join on NBA game id + team, falling back to
  date + team tricode; fails loudly if nothing joins.
- `Player Rest` = calendar days off between the player's
  appearances (opener `NA`, no sentinel); `Team Rest` carried
  alongside. Player logs carry `player_id`, `player`, `minutes`,
  `points` (defensive column mapping, fails on schema drift).
- Legacy API route `GET /nba_player_travel?start_season&end_season&team`
  is a thin wrapper returning the raw data frame. No player filter,
  no window, no contract envelope, no structured errors. It should
  not be consumed by the report as-is.

## Proposed endpoint

```
GET /v1/teams/<team>/players
GET /v1/teams/<team>/players/<player_id>/road-trip?from=YYYY-MM-DD&days=7..31
```

- Roster list first: the picker needs stable ids, not name search.
  Source: distinct players in the current-season game logs for the
  team, most recent appearance first. Response rows:
  `{player_id, player, last_game_date, games_played_season}`.
  Coverage caveat to verify before promising the picker: hoopR
  current-season player game logs must actually be populated
  in-season (schedule via hoopR is verified live 2026-12-22;
  player logs are not yet verified live).
- Player road-trip mirrors the team Contract C shape so the report
  reuses its rendering: `{data, meta}` envelope, `window`,
  `summary`, `games`, `legs`, `pinch_points`, `caveats`, same
  provenance block, ETag/Cache-Control, structured errors
  (unknown team/player = 404 with code, bad window = 400).
- Server-side caching like the feature table (per season, 6-hour
  refresh for the current season); player logs are the expensive
  load, never per-request.

## Contract fields (per game)

Team-game fields as in the team payload (tip-off UTC, venue, city,
tz, travel leg, TZ shift, rest, density, altitude), plus:

- `played` (bool), `minutes` (number/null), `player_rest_days`
  (calendar days since previous appearance; null + reason on first
  appearance in the data), `team_rest_days` for comparison.
- Summary: `team_games`, `games_played`, `minutes_total`,
  `team_travel_km`, `player_travel_km` (legs between venues where
  he played — see caveats), `back_to_backs_played`,
  `min_player_rest_days`.
- Pinch points: same thresholds, computed on appearances
  (back-to-back played, 3-in-4 played, eastward shift, long leg,
  altitude), each labelled as appearance-based.

## Honesty caveats (must be on the page, not just here)

- Player travel is **inferred from game logs**: venues where he
  played, joined to team legs. It is not flight data and does not
  show where he actually slept.
- **A DNP does not mean he did not travel.** Players usually travel
  with the team when inactive; `player_travel_km` therefore
  understates travel for anyone who sat games mid-trip. The
  comparison that is safe to draw is appearances and rest between
  appearances, not kilometres flown.
- Minutes are as recorded in the logs; a null is null, never 0.
- Mid-window trades / two-way movement: appearances are shown under
  the team he played for; if he changed teams inside the window the
  payload must say so (`teams_in_window`) rather than silently
  truncating.
- First appearance in the data has no player-rest value
  (`no_previous_appearance`), same discipline as team openers.

## Report section sketch

- Player picker under the team controls (quiet underlined select,
  populated from the roster endpoint; disabled with a visible note
  if the endpoint is unreachable — never a silent empty list).
- One comparison strip: games played vs team games, minutes,
  player rest minimum vs team minimum, appearances on back-to-backs.
- Small cumulative line: player appearance legs vs team cumulative
  km over the window, with the DNP caveat directly under it.
- Game table gains a played/minutes marker only when a player is
  selected; default report unchanged.
- URL state extends to `?player=<player_id>` so a shared link opens
  the same player view; unknown id falls back visibly like other
  parameters.

## Open questions for Jose

1. Picker scope: current roster only, or anyone who appeared for the
   team this season (includes traded-away players)?
2. Minutes in v1, or appearances/rest only until log coverage is
   verified live?
3. Is `player_travel_km` shown at all given the DNP caveat, or only
   the appearance/rest comparison?

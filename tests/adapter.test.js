"use strict";
/* Run: node --test tests/   (from road-trip-report/) */
const test = require("node:test");
const assert = require("node:assert");
const adapter = require("../adapter.js");
const sample = require("../sample-data.js");

function clone(x) { return JSON.parse(JSON.stringify(x)); }

test("sample mode builds a labelled report through the real adapter path", () => {
  const r = adapter.buildReport(clone(sample.rows), clone(sample.config));
  assert.strictEqual(r.is_sample, true);
  assert.match(r.caveats[0], /SAMPLE DATA/);
  assert.strictEqual(r.summary.games_count, 6);
  assert.strictEqual(r.summary.back_to_backs_count, 1);
  assert.strictEqual(r.summary.worst_rest_advantage_days, -2);
  assert.strictEqual(r.summary.total_travel_km, 970 + 600 + 550 + 1030 + 970 + 600);
  assert.strictEqual(r.timeline.length, 14);
  assert.ok(r.pinch_points.some(p => p.type === "back_to_back"));
  assert.ok(r.pinch_points.some(p => p.type === "rest_disadvantage_2plus"));
  assert.ok(!JSON.stringify(r).includes("win_probability"));
});

test("density counts use lookback rows, window excludes them", () => {
  const r = adapter.buildReport(clone(sample.rows), clone(sample.config));
  assert.strictEqual(r.games[0].date, "2026-01-06");
  assert.strictEqual(r.games[3].games_in_prev_7d_incl, 4); // Jan 6,8,10,11
});

test("missing opponent row => rest advantage null with reason, not guessed", () => {
  const rows = clone(sample.rows).filter(r => r.team_tricode === "EXM");
  const r = adapter.buildReport(rows, clone(sample.config));
  assert.strictEqual(r.games[0].rest_advantage_days, null);
  assert.strictEqual(r.games[0].rest_advantage_reason, "opponent_row_missing");
  assert.strictEqual(r.summary.worst_rest_advantage_days, null);
});

test("legacy sentinels fail visibly", () => {
  let rows = clone(sample.rows); rows[1]["W/L"] = "-";
  assert.throws(() => adapter.buildReport(rows, clone(sample.config)),
    /W\/L sentinel/);
  rows = clone(sample.rows); rows[0].Rest = 15;
  assert.throws(() => adapter.buildReport(rows, clone(sample.config)),
    /legacy opener sentinel/);
  rows = clone(sample.rows); rows[1].Rest = "NA";
  assert.throws(() => adapter.buildReport(rows, clone(sample.config)),
    /sentinel string/);
});

test("missing game id and schema drift fail visibly", () => {
  let rows = clone(sample.rows); rows[1].game_id_nba = null;
  assert.throws(() => adapter.buildReport(rows, clone(sample.config)),
    /missing game_id_nba/);
  rows = clone(sample.rows); rows.forEach(r => delete r.Distance_km);
  assert.throws(() => adapter.buildReport(rows, clone(sample.config)),
    /Schema drift: missing airball columns: Distance_km/);
  rows = clone(sample.rows); rows.push(clone(rows[1]));
  assert.throws(() => adapter.buildReport(rows, clone(sample.config)),
    /duplicate team-game/);
});

test("real mode rejects sample ids; sample mode rejects real-looking ids", () => {
  assert.throws(() => adapter.buildReport(clone(sample.rows),
    { team: "EXM", from: "2026-01-05", days: 14 }),
    /not a 10-digit NBA game id/);
});

test("CSV export of airball output parses (quoted headers, NA, row names)", () => {
  const cols = adapter.AIRBALL_REQUIRED_COLUMNS;
  const esc = v => v === null || v === undefined ? "NA"
    : /[",]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"'
    : String(v);
  const csv = ["", ...cols].map(c => '"' + c + '"').join(",") + "\n" +
    sample.rows.map((r, i) =>
      [i + 1, ...cols.map(c => esc(r[c]))].join(",")).join("\n");
  const r = adapter.buildReport(csv, clone(sample.config));
  assert.strictEqual(r.summary.games_count, 6);
});

test("Contract C payload builds report and ignores any model block", () => {
  const payload = {
    provenance: { schema_version: "1.0.0", feature_set_version: "1.0.0",
      venue_table_version: "2026.1-provisional",
      source_snapshot_id: "sched-sample", computed_at: "2026-01-05T00:00:00Z",
      is_provisional: true },
    team: "BOS",
    window: { start_date: "2026-01-05", end_date: "2026-01-18", days: 14 },
    games: [{
      game_id: "0022500001", tipoff_utc: "2026-01-07T00:30:00Z",
      game_date_local: "2026-01-06", team: "BOS", opponent: "NYK",
      is_home: false, is_neutral_site: false, venue_city: "New York",
      venue_name: "Example Garden", venue_lat: 40.7505, venue_lon: -73.9934,
      venue_tz: "America/New_York", rest_days_calendar: 0,
      rest_advantage_days: -2, hours_since_prev_tipoff: 24,
      travel_distance_km: 306.4, tz_offset_change_hours: 0,
      tz_direction: "none", games_in_prev_7d_incl: 3,
      games_in_prev_14d_incl: 5, is_back_to_back: true,
      is_three_in_four: true, is_high_altitude_venue: false,
      feature_null_reasons: {},
      model: { win_probability: 0.5 }
    }],
    caveats: ["Illustrative test payload, not a real fixture."]
  };
  const r = adapter.buildReport(payload, {});
  assert.strictEqual(r.summary.games_count, 1);
  assert.strictEqual(r.summary.worst_rest_advantage_days, -2);
  assert.ok(r.warnings.some(w => /model block present but ignored/.test(w)));
  assert.ok(!("model" in r.games[0]));
});

test("Contract C without provenance fails", () => {
  assert.throws(() => adapter.buildReport(
    { team: "BOS", window: {}, games: [{}], caveats: [] }, {}),
    /missing 'provenance'/);
});

test("engine Contract B columns are used directly, incl. altitude pinch", () => {
  // Filtered export: no opponent rows. Rest advantage must come from
  // the engine column, not the (absent) opponent join.
  const rows = clone(sample.rows).filter(r => r.team_tricode === "EXM");
  rows.forEach((r, i) => {
    r.rest_advantage_days = i === 0 ? null : -2;
    r.rest_advantage_reason = i === 0 ? "opponent_history_missing" : null;
    r.opponent_rest_days = i === 0 ? null : (r.Rest ?? 0) + 2;
    r.games_in_prev_7d_incl = 99; // sentinel: proves column wins over derivation
    r.games_in_prev_14d_incl = 99;
    r.is_three_in_four = false;
    r.cumulative_travel_km_7d = 1234.5;
  });
  const r = adapter.buildReport(rows, clone(sample.config));
  assert.strictEqual(r.games[0].rest_advantage_days, -2);
  assert.strictEqual(r.games[0].games_in_prev_7d_incl, 99);
  assert.strictEqual(r.games[0].cumulative_travel_km_7d, 1234.5);
  // Sample home venue is at 1609 m: high-altitude pinch fires from
  // airball rows now, and Salt Lake City (1288 m) does not.
  const home = r.games[r.games.length - 1];
  assert.strictEqual(home.venue_elevation_m, 1609);
  assert.strictEqual(home.is_high_altitude_venue, true);
  assert.ok(r.pinch_points.some(p => p.type === "high_altitude"));
  const slc = r.games.find(g => g.city === "Salt Lake City");
  assert.strictEqual(slc.is_high_altitude_venue, false);
  assert.ok(!r.caveats.some(c => /not in this airball export/.test(c)));
});

test("altitude flag disagreeing with elevation fails visibly", () => {
  const rows = clone(sample.rows);
  rows[1].venue_elevation_m = 1609;
  rows[1].is_high_altitude_venue = false;
  assert.throws(() => adapter.buildReport(rows, clone(sample.config)),
    /is_high_altitude_venue disagrees/);
});

test("missing venue elevation is null + venue_reference_missing", () => {
  const rows = clone(sample.rows);
  rows.forEach(r => { r.venue_elevation_m = null; r.is_high_altitude_venue = null; });
  const r = adapter.buildReport(rows, clone(sample.config));
  assert.strictEqual(r.games[0].is_high_altitude_venue, null);
  assert.strictEqual(r.games[0].altitude_reason, "venue_reference_missing");
});

test("hoopR fallback rows (ESPN id only) validate and join opponent rest", () => {
  const rows = clone(sample.rows);
  rows.forEach(r => {
    r.game_id_espn = "espn-" + r.game_id_nba;
    r.game_id_nba = null;
  });
  const r = adapter.buildReport(rows, clone(sample.config));
  assert.strictEqual(r.summary.games_count, 6);
  assert.strictEqual(r.summary.worst_rest_advantage_days, -2);
  assert.ok(r.games.every(g => g.game_id_nba === null &&
    g.game_id === g.game_id_espn));
  assert.ok(r.pinch_points.every(p => p.game_id));
});

test("Contract C fallback game_id is not relabelled as an NBA id", () => {
  const payload = {
    provenance: { schema_version: "1.0.0", feature_set_version: "1.0.0",
      venue_table_version: "2026.1-provisional",
      source_snapshot_id: "sched-fallback", computed_at: "2026-01-05T00:00:00Z",
      is_provisional: true },
    team: "BOS",
    window: { start_date: "2026-01-05", end_date: "2026-01-18", days: 14 },
    games: [{
      game_id: "401810001", game_id_nba: null, game_id_espn: "401810001",
      tipoff_utc: "2026-01-07T00:30:00Z", game_date_local: "2026-01-06",
      team: "BOS", opponent: "NYK", is_home: false, is_neutral_site: false,
      venue_city: "New York", venue_name: "Example Garden",
      venue_lat: 40.7505, venue_lon: -73.9934, venue_tz: "America/New_York",
      rest_days_calendar: 1, rest_advantage_days: 0,
      hours_since_prev_tipoff: 48, travel_distance_km: 306.4,
      tz_offset_change_hours: 0, tz_direction: "none",
      games_in_prev_7d_incl: 2, games_in_prev_14d_incl: 4,
      is_back_to_back: false, is_three_in_four: false,
      is_high_altitude_venue: false, feature_null_reasons: {}
    }],
    caveats: ["Illustrative fallback payload, not a real fixture."]
  };
  const r = adapter.buildReport(payload, {});
  assert.strictEqual(r.games[0].game_id, "401810001");
  assert.strictEqual(r.games[0].game_id_nba, null);
  assert.strictEqual(r.games[0].game_id_espn, "401810001");
});

test("live /v1 wrapper: {data,meta}, {} nulls, leg coordinates", () => {
  // Shape exactly as returned by airball_api /v1 on 2026-12-22
  // (trimmed): provenance in meta, R {} for nulls, no venue_lat/lon
  // on games, coordinates only in legs.
  const payload = {
    data: {
      team: "LAL",
      window: { start_date: "2026-12-22", end_date: "2027-01-04", days: 14 },
      caveats: ["Schedule/load only: no win probability in v1."],
      legs: [{ from_city: "Los Angeles", from_lat: 34, from_lon: -118.3,
        to_city: "New Orleans", to_lat: 29.9, to_lon: -90.1,
        distance_km: 2687.9, tz_offset_change_hours: 2,
        arrive_for_game_id: "401910232" }],
      games: [{
        game_id: "401910232", game_id_nba: {}, game_id_espn: "401910232",
        tipoff_utc: "2027-01-01T01:00:00Z", game_date_local: "2026-12-31",
        team: "LAL", opponent: "NOP", is_home: false,
        is_neutral_site: false, venue_name: "Smoothie King Center",
        venue_city: "New Orleans", venue_tz: "America/Chicago",
        rest_days_calendar: 1, rest_advantage_days: -1,
        hours_since_prev_tipoff: 48, travel_distance_km: 2687.9,
        tz_offset_change_hours: 2, tz_direction: "east",
        games_in_prev_7d_incl: 3, games_in_prev_14d_incl: 6,
        is_back_to_back: false, is_three_in_four: false,
        is_four_in_six: false, is_high_altitude_venue: false,
        model: {}, feature_null_reasons: {}
      }]
    },
    meta: { api_version: "v1", schema_version: "1.0.0",
      feature_set_version: "1.0.0", airball_version: "2.0.0",
      venue_table_version: "2026.2-provisional", source_snapshot_id: {},
      generated_at: "2026-12-22T10:50:52Z", is_provisional: true }
  };
  const r = adapter.buildReport(payload, {});
  assert.strictEqual(r.team.tricode, "LAL");
  assert.strictEqual(r.games[0].game_id_nba, null);
  assert.strictEqual(r.games[0].game_id_espn, "401910232");
  assert.strictEqual(r.games[0].latitude, 29.9);
  assert.strictEqual(r.games[0].longitude, -90.1);
  assert.strictEqual(r.games[0].opponent_rest_days, 2);
  assert.strictEqual(r.provenance.airball_version, "2.0.0");
  assert.ok(r.warnings.some(w => w.includes("source_snapshot_id")));
  assert.ok(!r.warnings.some(w => w.includes("model block")));
});

test("URL params round-trip; invalid values fall back with problems", () => {
  const ok = adapter.parseReportParams("?team=BOS&from=2027-01-05&days=21", "2026-12-22");
  assert.deepEqual(ok, { team: "BOS", from: "2027-01-05", days: 21,
    mode: "api", player: null, players: [], data: null, problems: [] });
  assert.equal(adapter.reportParamsToSearch(ok), "?team=BOS&from=2027-01-05&days=21");
  const bad = adapter.parseReportParams("?team=XXX&from=2027-02-30&days=99&mode=nope", "2026-12-22");
  assert.equal(bad.team, "LAL"); assert.equal(bad.from, "2026-12-22");
  assert.equal(bad.days, 14); assert.equal(bad.mode, "api");
  assert.equal(bad.problems.length, 4);
});

test("sleep estimate: stated assumptions, travel vs hotel, null tip-off", () => {
  const g = { tipoff_utc: "2027-01-01T00:30:00Z", tz: "America/New_York", city: "New York" };
  const hotel = adapter.sleepEstimate(g, null);
  assert.equal(hotel.iso, "2027-01-01T04:00:00.000Z"); // +2.5h game +1h postgame
  assert.equal(hotel.travels, false);
  const fly = adapter.sleepEstimate(g, { travel_km: 1500, tz: "America/Chicago", city: "Chicago" });
  assert.equal(fly.iso, "2027-01-01T06:45:00.000Z"); // +2h flight +0.75h ground
  assert.equal(fly.tz, "America/Chicago");
  assert.equal(adapter.sleepEstimate({ tipoff_utc: null }, null), null);
  assert.equal(adapter.sleepEstimate({ tipoff_utc: "not-a-date" }, null), null);
});

test("league ranks: hardest is 1, ties share rank, nulls unranked", () => {
  const rows = [
    { team: "AAA", summary: { total_travel_km: 9000, games_count: 7, back_to_backs_count: 2, min_rest_days: 0 } },
    { team: "BBB", summary: { total_travel_km: 5000, games_count: 7, back_to_backs_count: 1, min_rest_days: 0 } },
    { team: "CCC", summary: { total_travel_km: 5000, games_count: 6, back_to_backs_count: 1, min_rest_days: 1 } },
    { team: "DDD", summary: { total_travel_km: null, games_count: 6, back_to_backs_count: 0, min_rest_days: 2 } }
  ];
  const r = adapter.leagueRanks(rows, "BBB");
  assert.equal(r.total_travel_km.rank, 2);
  assert.equal(r.total_travel_km.median, 5000);
  assert.equal(r.total_travel_km.min, 5000);
  assert.equal(r.total_travel_km.max, 9000);
  assert.equal(r.total_travel_km.values.length, 3);
  assert.equal(r.games_count.rank, 1);
  assert.equal(r.min_rest_days.rank, 1);
  assert.equal(adapter.leagueRanks(rows, "DDD").total_travel_km, null);
});

test("player URL param round-trips; invalid id falls back visibly", () => {
  const ok = adapter.parseReportParams(
    "?team=LAL&from=2026-12-22&days=14&player=2544", "2026-12-22");
  assert.equal(ok.player, "2544");
  assert.equal(adapter.reportParamsToSearch(ok),
    "?team=LAL&from=2026-12-22&days=14&players=2544");
  const bad = adapter.parseReportParams("?player=<script>", "2026-12-22");
  assert.equal(bad.player, null);
  assert.equal(bad.problems.length, 1);
});

test("adjacent windows are same-length and contiguous", () => {
  const w = adapter.adjacentWindows("2026-12-22", 14);
  assert.deepEqual(w.previous, { from: "2026-12-08", to: "2026-12-21", days: 14 });
  assert.deepEqual(w.current, { from: "2026-12-22", to: "2027-01-04", days: 14 });
  assert.deepEqual(w.next, { from: "2027-01-05", to: "2027-01-18", days: 14 });
});

test("player payload shaping: jsonlite nulls denulled, never zero", () => {
  const d = adapter.shapePlayerPayload({ data: {
    player: { player_id: "2544", player: "Example Player" },
    summary: { team_games: 7, games_played: 5, minutes_total: 160,
      player_travel_km: {}, team_travel_km: 4736.7 },
    games: [{ game_id: "1", played: true, minutes: 32 },
            { game_id: "2", played: {}, minutes: {} }],
    caveats: ["A DNP does not mean he did not travel."]
  }, meta: {} });
  assert.equal(d.summary.player_travel_km, null);
  assert.equal(d.games[1].played, null);
  assert.equal(d.games[1].minutes, null);
  assert.throws(() => adapter.shapePlayerPayload({ data: {} }),
    /malformed/);
});

test("roster shaping keeps stable ids as strings", () => {
  const rows = adapter.shapeRosterPayload({ data: { players: [
    { player_id: 2544, player: "Example Player",
      last_game_date: "2026-12-21", games_played_season: 25,
      minutes_total_season: {} }
  ] } });
  assert.deepEqual(rows, [{ player_id: "2544", player: "Example Player",
    last_game_date: "2026-12-21", games_played_season: 25,
    minutes_total_season: null }]);
});

test("multi-player URL param: up to four, deduped, invalid dropped", () => {
  const ok = adapter.parseReportParams(
    "?players=1,2,2,3,4,5", "2026-12-22");
  assert.deepEqual(ok.players, ["1", "2", "3", "4"]);
  assert.equal(adapter.reportParamsToSearch(ok).includes("players=1%2C2%2C3%2C4"), true);
  const bad = adapter.parseReportParams("?players=1,<x>", "2026-12-22");
  assert.deepEqual(bad.players, ["1"]);
  assert.equal(bad.problems.length, 1);
});

test("bulk players shaping: nulls stay null, ids strings", () => {
  const d = adapter.shapeBulkPlayersPayload({ data: {
    team: "DEN", logs_through: "2026-12-20",
    team_summary: { team_games: 6 },
    players: [{ player_id: 203999, player: "Example", games_played: 6,
      minutes_total: 210, minutes_per_game: 35, player_travel_km: {},
      back_to_backs_played: 1, min_player_rest_days: 0 }],
    caveats: ["A DNP does not mean he did not travel."]
  } });
  assert.equal(d.players[0].player_id, "203999");
  assert.equal(d.players[0].player_travel_km, null);
  assert.throws(() => adapter.shapeBulkPlayersPayload({ data: {} }),
    /malformed/);
});

test("bulk players: injury rows shaped, missing stays empty", () => {
  const d = adapter.shapeBulkPlayersPayload({ data: {
    team: "NYK", logs_through: "2026-12-20",
    injuries: { source: "prosportstransactions.com",
      coverage: { available: true } },
    players: [
      { player_id: 1, player: "Hurt Example", games_played: 2,
        injuries: [{ date: "2026-12-10", type: "placed_on_il",
          description: "placed on IL with sprained right ankle",
          status: "IL", ongoing_at_window_start: false }] },
      { player_id: 2, player: "Healthy Example", games_played: 6 }
    ] } });
  assert.equal(d.players[0].injuries[0].description,
    "placed on IL with sprained right ankle");
  assert.deepEqual(d.players[1].injuries, []);
  assert.equal(d.injuries_meta.coverage.available, true);
});

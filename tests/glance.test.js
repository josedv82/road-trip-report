"use strict";
/* Run: node --test tests/glance.test.js  (from road-trip-report/) */
const test = require("node:test");
const assert = require("node:assert");
const adapter = require("../adapter.js");
const glance = require("../glance.js");
const sample = require("../sample-data.js");

function clone(x) { return JSON.parse(JSON.stringify(x)); }
function sampleReport() {
  return adapter.buildReport(clone(sample.rows), clone(sample.config));
}

test("sample projection: strict subset, sample labelling preserved", () => {
  const r = sampleReport();
  const g = glance.glanceFromReport(r);
  assert.strictEqual(g.is_sample, true);
  assert.match(g.caveats[0], /SAMPLE DATA/);
  assert.deepStrictEqual(g.team, r.team);
  assert.deepStrictEqual(g.window, r.window);
  assert.deepStrictEqual(g.provenance, r.provenance);
  assert.strictEqual(g.summary.games_count, 6);
  // Sample numbers unchanged by the partial-sum fix (all legs present).
  assert.strictEqual(g.summary.total_travel_km, 4720);
  assert.strictEqual(g.summary.total_travel_incomplete, false);
  assert.strictEqual(g.summary.total_travel_null_reason, null);
  assert.strictEqual(g.summary.net_tz_shift_hours, r.summary.net_tz_shift_hours);
  assert.ok(!("games" in g) && !("legs" in g) && !("timeline" in g));
  assert.ok(g.pinch_points.length <= 3);
  for (const p of g.pinch_points)
    assert.ok(r.pinch_points.some(q => JSON.stringify(q) === JSON.stringify(p)));
  assert.strictEqual(g.next_game.opponent_tricode, "PHX");
  assert.strictEqual(g.next_game.date, "2026-01-06");
  assert.strictEqual(g.next_game.rest_days, 2);
  assert.strictEqual(g.next_game.travel_km, 970);
  assert.strictEqual(g.next_game.tz_shift_hours, -1);
  assert.ok(!JSON.stringify(g).includes("win_probability"));
});

test("top-3 cap and deterministic ranking: type priority, then date", () => {
  const pinch = [
    { type: "long_haul_leg_2500km_plus", game_id_nba: "g1", date: "2026-01-06", detail: "x" },
    { type: "back_to_back", game_id_nba: "g2", date: "2026-01-07", detail: "x" },
    { type: "rest_disadvantage_2plus", game_id_nba: "g3", date: "2026-01-09", detail: "x" },
    { type: "back_to_back", game_id_nba: "g4", date: "2026-01-05", detail: "x" },
    { type: "four_in_six", game_id_nba: "g5", date: "2026-01-08", detail: "x" },
    { type: "some_future_type", game_id_nba: "g6", date: "2026-01-04", detail: "x" }
  ];
  assert.deepStrictEqual(
    glance.rankPinchPoints(pinch).map(p => p.game_id_nba),
    ["g3", "g4", "g2", "g5", "g1", "g6"]);
  const r = sampleReport();
  r.pinch_points = pinch;
  const g = glance.glanceFromReport(r);
  assert.deepStrictEqual(g.pinch_points.map(p => p.game_id_nba),
    ["g3", "g4", "g2"]);
  // Input report is not mutated by ranking.
  assert.deepStrictEqual(r.pinch_points.map(p => p.game_id_nba),
    ["g1", "g2", "g3", "g4", "g5", "g6"]);
});

test("empty window: next_game null, no pinch points, counts zero", () => {
  const g = glance.glanceFromReport({
    schema_version: "road-trip-adapter/1.0.0", is_sample: false,
    team: { tricode: "BOS", name: "Boston Celtics" },
    window: { start_date: "2026-02-01", end_date: "2026-02-14", days: 14 },
    summary: { games_count: 0, home_games: 0, away_games: 0,
      back_to_backs_count: 0, total_travel_km: 0, total_travel_mi: 0,
      total_travel_incomplete: false, total_travel_null_reason: null,
      net_tz_shift_hours: 0, net_tz_shift_incomplete: false,
      net_tz_shift_null_reason: null, worst_rest_advantage_days: null,
      non_game_days: 14 },
    games: [], pinch_points: [], caveats: [], provenance: { source: "test" }
  });
  assert.strictEqual(g.next_game, null);
  assert.deepStrictEqual(g.pinch_points, []);
  assert.strictEqual(g.summary.games_count, 0);
  assert.strictEqual(g.is_sample, false);
});

test("missing leg => total null + incomplete_window, never partial sum", () => {
  const rows = clone(sample.rows);
  const target = rows.find(r => r.game_id_nba === "SAMPLE-003" &&
    r.team_tricode === "EXM");
  target.Distance_km = null;
  target.Distance_direct_km = null;
  target["Shift (hrs)"] = null;
  const r = adapter.buildReport(rows, clone(sample.config));
  assert.strictEqual(r.summary.total_travel_km, null);
  assert.strictEqual(r.summary.total_travel_mi, null);
  assert.strictEqual(r.summary.total_travel_incomplete, true);
  assert.strictEqual(r.summary.total_travel_null_reason, "incomplete_window");
  assert.strictEqual(r.summary.net_tz_shift_hours, null);
  assert.strictEqual(r.summary.net_tz_shift_incomplete, true);
  assert.ok(r.caveats.some(c => /partial sum is never/.test(c)));
  const g = glance.glanceFromReport(r);
  assert.strictEqual(g.summary.total_travel_km, null);
  assert.strictEqual(g.summary.total_travel_null_reason, "incomplete_window");
  assert.strictEqual(g.is_sample, true);
});

test("season opener has no leg: out of scope, total stays complete", () => {
  const rows = clone(sample.rows);
  // Move the window to include the opener (SAMPLE-000, null leg,
  // rest_reason no_previous_game); its null must not poison the total.
  const cfg = clone(sample.config);
  cfg.from = "2026-01-03";
  const r = adapter.buildReport(rows, cfg);
  assert.strictEqual(r.games[0].rest_reason, "no_previous_game");
  assert.strictEqual(r.games[0].travel_km, null);
  assert.strictEqual(r.summary.total_travel_incomplete, false);
  assert.strictEqual(r.summary.total_travel_km, 4720);
});

test("next_game nulls stay null with reason; non-report fails loudly", () => {
  const r = sampleReport();
  r.games = [Object.assign({}, r.games[0],
    { rest_days: null, rest_reason: "no_previous_game",
      travel_km: null, travel_mi: null, tz_shift_hours: null })];
  const g = glance.glanceFromReport(r);
  assert.strictEqual(g.next_game.rest_days, null);
  assert.strictEqual(g.next_game.rest_reason, "no_previous_game");
  assert.strictEqual(g.next_game.travel_km, null);
  assert.strictEqual(g.next_game.tz_shift_hours, null);
  assert.throws(() => glance.glanceFromReport(null), /adapter report/);
  assert.throws(() => glance.glanceFromReport({ team: {}, window: {},
    summary: {}, games: "nope" }), /games must be an array/);
});

test("four_in_six pinch fires from engine column (was never emitted)", () => {
  const rows = clone(sample.rows).filter(r => r.team_tricode === "EXM");
  rows.forEach(r => { r.is_four_in_six = r.game_id_nba === "SAMPLE-004"; });
  const r = adapter.buildReport(rows, clone(sample.config));
  assert.ok(r.pinch_points.some(p => p.type === "four_in_six" &&
    p.game_id_nba === "SAMPLE-004"));
});

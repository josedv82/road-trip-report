/*
 * Meta Display "glance" projection — NBA Schedule Intelligence suite.
 *
 * Implements the glance variant in ../data-contracts.md §5.3 for the
 * Road Trip Report: a strict projection of a finished adapter report
 * (adapter.js buildReport output), not a dialect. Every field keeps
 * the name and type it has in the full report; this file computes no
 * schedule features, it only selects, ranks pinch points, and picks
 * the next game. The R twin is glance_payload() in
 * migration-2026-12-12/airball_api/R/v1.R, projecting
 * road_trip_payload() output with the same ranking.
 *
 * Shape:
 *   { schema_version, is_sample, team, window, summary,
 *     pinch_points (top 3), next_game | null, caveats, provenance }
 * summary carries counts/totals only (the full report's summary,
 * copied verbatim, including total_travel_incomplete /
 * total_travel_null_reason so a null total is never read as zero).
 * next_game is the first game in the window (the projection has no
 * clock, so "next" is relative to the window, deterministically);
 * it is null when the window has no games. Nulls stay null, with
 * rest_reason carried when the report has one.
 *
 * Pinch ranking (deterministic, documented order): type priority
 *   rest_disadvantage_2plus, back_to_back, three_in_four,
 *   four_in_six, high_altitude, eastward_shift_2plus,
 *   long_haul_leg_2500km_plus
 * (unknown types after known ones, for forward compatibility), then
 * date, then game_id (NBA id, or ESPN id on hoopR fallback rows),
 * then original position.
 *
 * Sample labelling is preserved: is_sample, the SAMPLE caveat and
 * provenance are copied, never dropped. No win probability anywhere:
 * v1 is schedule/load only (Jose, 2026-12-11).
 */
(function (global) {
  "use strict";

  var PINCH_PRIORITY = [
    "rest_disadvantage_2plus",
    "back_to_back",
    "three_in_four",
    "four_in_six",
    "high_altitude",
    "eastward_shift_2plus",
    "long_haul_leg_2500km_plus"
  ];
  var SUMMARY_FIELDS = [
    "games_count", "home_games", "away_games", "back_to_backs_count",
    "total_travel_km", "total_travel_mi",
    "total_travel_incomplete", "total_travel_null_reason",
    "net_tz_shift_hours", "net_tz_shift_incomplete",
    "net_tz_shift_null_reason",
    "worst_rest_advantage_days", "non_game_days"
  ];

  function copy(x) {
    return x == null ? x : JSON.parse(JSON.stringify(x));
  }
  function orNull(v) { return v === undefined ? null : v; }

  function rankPinchPoints(pinchPoints) {
    return (pinchPoints || []).map(function (p, i) {
      var rank = PINCH_PRIORITY.indexOf(p.type);
      return { p: p, i: i, rank: rank === -1 ? PINCH_PRIORITY.length : rank };
    }).sort(function (a, b) {
      if (a.rank !== b.rank) return a.rank - b.rank;
      var da = a.p.date || "", db = b.p.date || "";
      if (da !== db) return da < db ? -1 : 1;
      var ga = a.p.game_id || a.p.game_id_nba || "",
          gb = b.p.game_id || b.p.game_id_nba || "";
      if (ga !== gb) return ga < gb ? -1 : 1;
      return a.i - b.i;
    }).map(function (x) { return copy(x.p); });
  }

  function projectSummary(summary) {
    var out = {};
    SUMMARY_FIELDS.forEach(function (k) { out[k] = orNull(summary[k]); });
    /* Reports built before the incomplete-total fields existed never
     * had a null total; default the flags rather than inventing a
     * reason for a present total. A null total with no reason is
     * labelled incomplete_window, the only reason totals go null. */
    if (out.total_travel_incomplete === null)
      out.total_travel_incomplete = out.total_travel_km === null;
    if (out.total_travel_null_reason === null &&
        out.total_travel_incomplete)
      out.total_travel_null_reason = "incomplete_window";
    if (out.net_tz_shift_incomplete === null)
      out.net_tz_shift_incomplete = out.net_tz_shift_hours === null;
    if (out.net_tz_shift_null_reason === null &&
        out.net_tz_shift_incomplete)
      out.net_tz_shift_null_reason = "incomplete_window";
    return out;
  }

  function projectNextGame(games) {
    if (!games.length) return null;
    var g = games.slice().sort(function (a, b) {
      var ta = a.tipoff_utc || a.date || "", tb = b.tipoff_utc || b.date || "";
      if (ta !== tb) return ta < tb ? -1 : 1;
      var ga = a.game_id || a.game_id_nba || "",
          gb = b.game_id || b.game_id_nba || "";
      return ga < gb ? -1 : ga > gb ? 1 : 0;
    })[0];
    return {
      game_id: orNull(g.game_id || g.game_id_nba || g.game_id_espn),
      game_id_nba: orNull(g.game_id_nba),
      game_id_espn: orNull(g.game_id_espn),
      opponent: orNull(g.opponent),
      opponent_tricode: orNull(g.opponent_tricode),
      date: orNull(g.date),
      tipoff_utc: orNull(g.tipoff_utc),
      location: orNull(g.location),
      city: orNull(g.city),
      rest_days: orNull(g.rest_days),
      rest_reason: orNull(g.rest_reason),
      travel_km: orNull(g.travel_km),
      travel_mi: orNull(g.travel_mi),
      tz_shift_hours: orNull(g.tz_shift_hours)
    };
  }

  /* Pure projection: report in, glance out. The input is not mutated.
   * Fails loudly on a non-report, like the adapter; an empty games
   * array is a valid window and yields next_game: null. */
  function glanceFromReport(report) {
    if (!report || typeof report !== "object" || Array.isArray(report))
      throw new TypeError("glanceFromReport: expected an adapter report object.");
    ["team", "window", "summary"].forEach(function (k) {
      if (!report[k] || typeof report[k] !== "object")
        throw new TypeError("glanceFromReport: report." + k + " is missing.");
    });
    if (!Array.isArray(report.games))
      throw new TypeError("glanceFromReport: report.games must be an array.");
    return {
      schema_version: orNull(report.schema_version),
      is_sample: !!report.is_sample,
      team: copy(report.team),
      window: copy(report.window),
      summary: projectSummary(report.summary),
      pinch_points: rankPinchPoints(report.pinch_points).slice(0, 3),
      next_game: projectNextGame(report.games),
      caveats: copy(report.caveats || []),
      provenance: copy(report.provenance || {})
    };
  }

  var api = {
    PINCH_PRIORITY: PINCH_PRIORITY,
    glanceFromReport: glanceFromReport,
    rankPinchPoints: rankPinchPoints
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.RoadTripGlance = api;
})(typeof window !== "undefined" ? window : globalThis);

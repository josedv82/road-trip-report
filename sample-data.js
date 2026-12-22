/*
 * SAMPLE DATA ONLY — fictionalised fixtures and values, in the exact
 * airball compute_travel_features() column schema so sample mode
 * exercises the same adapter/validation path as real data.
 * Team "EXM" does not exist; game ids carry a SAMPLE- prefix; dates,
 * rest, distances and shifts are invented for layout. City/venue names
 * are used only to make the geography legible. Never use for planning.
 */
(function (global) {
  "use strict";
  function row(o) {
    return Object.assign({
      game_id_espn: null, Season: "2025-26", Phase: "RS",
      season_phase: "regular", is_neutral_site: false, "W/L": null,
      rest_reason: null, "Return Home": "No", Month: "Jan", Week: 1
    }, o);
  }
  function game(id, date, tip, team, tri, opp, oppTri, loc, city, venue,
                lat, lon, tz, rest, km, shift, dLat, dLon) {
    return row({
      game_id_nba: id, Date: date, tipoff_utc: tip,
      Team: team, team_tricode: tri, Opponent: opp,
      opponent_tricode: oppTri, Location: loc, City: city, Venue: venue,
      Latitude: lat, Longitude: lon, TZ: tz, Rest: rest,
      hours_since_prev_tipoff: rest === null ? null : (rest + 1) * 24,
      Distance_direct_km: km, Distance_km: km, "Shift (hrs)": shift,
      Route: km === 0 ? "No Travel" : "Sample route",
      Distance: km === null ? null : Math.round(km * 0.621371),
      Distance_direct: km === null ? null : Math.round(km * 0.621371),
      "Direction (E/W)": shift > 0 ? "East" : shift < 0 ? "West" : "None",
      "Flight Time": km ? Math.max(km * 0.621371 / 550, 55 / 60) : null,
      "d.Latitude": dLat, "d.Longitude": dLon,
      venue_elevation_m: ELEV[city] != null ? ELEV[city] : null,
      is_high_altitude_venue: ELEV[city] != null ? ELEV[city] >= 1500 : null
    });
  }
  /* Sample elevations (rounded, fictionalised like everything here):
   * Example City sits at Denver-like altitude so the high-altitude
   * pinch point fires in sample mode; Salt Lake City stays below the
   * 1500 m convention. */
  var ELEV = { "Example City (sample)": 1609, "Phoenix": 331,
    "Los Angeles": 71, "San Francisco": 5, "Portland": 15,
    "Salt Lake City": 1288 };
  var HOME = { city: "Example City (sample)", venue: "Example Arena (sample)",
               lat: 39.7, lon: -104.9, tz: "America/Denver" };
  var rows = [
    /* Pre-window lookback row (sample) so density/rest are honest. */
    game("SAMPLE-000", "2026-01-03", "2026-01-04T02:00:00Z",
      "Example Team", "EXM", "Sample Opponent", "BOS", "Home",
      HOME.city, HOME.venue, HOME.lat, HOME.lon, HOME.tz,
      null, null, null, null, null),
    game("SAMPLE-001", "2026-01-06", "2026-01-07T02:00:00Z",
      "Example Team", "EXM", "Phoenix Suns", "PHX", "Away",
      "Phoenix", "Sample venue", 33.4457, -112.0712, "America/Phoenix",
      2, 970, -1, HOME.lat, HOME.lon),
    game("SAMPLE-002", "2026-01-08", "2026-01-09T03:30:00Z",
      "Example Team", "EXM", "Los Angeles Lakers", "LAL", "Away",
      "Los Angeles", "Sample venue", 34.0430, -118.2673,
      "America/Los_Angeles", 1, 600, 0, 33.4457, -112.0712),
    game("SAMPLE-003", "2026-01-10", "2026-01-11T03:30:00Z",
      "Example Team", "EXM", "Golden State Warriors", "GSW", "Away",
      "San Francisco", "Sample venue", 37.7680, -122.3877,
      "America/Los_Angeles", 1, 550, 0, 34.0430, -118.2673),
    game("SAMPLE-004", "2026-01-11", "2026-01-12T03:00:00Z",
      "Example Team", "EXM", "Portland Trail Blazers", "POR", "Away",
      "Portland", "Sample venue", 45.5316, -122.6668,
      "America/Los_Angeles", 0, 1030, 0, 37.7680, -122.3877),
    game("SAMPLE-005", "2026-01-14", "2026-01-15T02:00:00Z",
      "Example Team", "EXM", "Utah Jazz", "UTA", "Away",
      "Salt Lake City", "Sample venue", 40.7683, -111.9011,
      "America/Denver", 2, 970, 1, 45.5316, -122.6668),
    game("SAMPLE-006", "2026-01-16", "2026-01-17T02:00:00Z",
      "Example Team", "EXM", "Boston Celtics", "BOS", "Home",
      HOME.city, HOME.venue, HOME.lat, HOME.lon, HOME.tz,
      1, 600, 0, 40.7683, -111.9011)
  ];
  rows[0].rest_reason = "no_previous_game";
  /* Opponent rows (sample) — adapter joins these for rest advantage. */
  [["SAMPLE-001", "PHX", "Phoenix Suns", 1],
   ["SAMPLE-002", "LAL", "Los Angeles Lakers", 2],
   ["SAMPLE-003", "GSW", "Golden State Warriors", 1],
   ["SAMPLE-004", "POR", "Portland Trail Blazers", 2],
   ["SAMPLE-005", "UTA", "Utah Jazz", 1],
   ["SAMPLE-006", "BOS", "Boston Celtics", 3]
  ].forEach(function (o) {
    var g = rows.filter(function (r) { return r.game_id_nba === o[0]; })[0];
    rows.push(game(o[0], g.Date, g.tipoff_utc, o[2], o[1],
      "Example Team", "EXM", g.Location === "Home" ? "Away" : "Home",
      g.City, g.Venue, g.Latitude, g.Longitude, g.TZ,
      o[3], null, null, null, null));
  });

  var sample = {
    isSample: true,
    config: { team: "EXM", from: "2026-01-05", days: 14, isSample: true,
      provenance: { source: "sample-data.js (fictionalised)",
        venue_table_version: "sample", is_provisional: true } },
    rows: rows
  };
  if (typeof module !== "undefined" && module.exports) module.exports = sample;
  global.RoadTripSample = sample;
})(typeof window !== "undefined" ? window : globalThis);

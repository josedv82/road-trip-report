/*
 * Road Trip Report data adapter — NBA Schedule Intelligence suite.
 *
 * Presentation layer only. This file does NOT compute schedule features
 * from raw fixtures; it consumes feature rows already computed by the
 * airball R package (compute_travel_features() / nba_travel(), PR #7
 * replace-nbastatr) or a Contract C Road Trip Report payload served by
 * airball_api (see ../data-contracts.md §5), validates them against the
 * contract, and shapes them for display (window selection, summary
 * aggregates, pinch-point flags per contract thresholds). Contract B
 * fields (rest advantage, density counts, altitude) are read from the
 * airball columns when present; for older PR #7 exports without them
 * the adapter falls back to the opponent-row join / lookback counts
 * and reports altitude as unavailable, never invented.
 *
 * Modes (config change, not a rewrite):
 *   sample  — built-in fictionalised rows in the exact airball schema
 *             (sample-data.js); every value labelled sample.
 *   file    — user picks a .json / .csv export of airball output.
 *   url     — fetch() a JSON/CSV URL (e.g. airball_api /v1 later).
 *
 * Validation fails loudly: schema drift, missing game IDs, duplicate
 * team-game rows and legacy sentinel values (Rest = 15 on an opener,
 * W/L = "-", "NA" strings in numeric fields) are errors, never silently
 * repaired or replaced with sample data.
 *
 * No win probability anywhere: v1 is schedule/load only (Jose, 2026-12-11).
 */
(function (global) {
  "use strict";

  var SCHEMA_VERSION = "road-trip-adapter/1.0.0";
  var KM_TO_MI = 0.621371;

  /* Game identity, mirroring airball/airball_api: hoopR fallback rows
   * may carry game_id_nba = null with only an ESPN ID. Join/dedupe on
   * whichever ID is present (prefixed so namespaces cannot collide);
   * display game_id falls back to ESPN while game_id_nba stays null. */
  function gameKey(r) {
    if (!isNullish(r.game_id_nba)) return "nba:" + r.game_id_nba;
    if (!isNullish(r.game_id_espn)) return "espn:" + r.game_id_espn;
    return null;
  }
  function displayGameId(r) {
    return !isNullish(r.game_id_nba) ? String(r.game_id_nba)
      : (!isNullish(r.game_id_espn) ? String(r.game_id_espn) : null);
  }

  /* Exact columns emitted by airball compute_travel_features() as
   * implemented in migration-2026-12-12/airball/R/travel_features.R.
   * Required = adapter cannot render honestly without it.
   * Optional = used when present, absence is a warning, not an error. */
  var AIRBALL_REQUIRED = [
    "game_id_nba", "game_id_espn", "Season", "Phase", "season_phase",
    "Date", "tipoff_utc", "Team", "team_tricode", "Opponent",
    "opponent_tricode", "Location", "is_neutral_site", "W/L",
    "City", "Venue", "Latitude", "Longitude", "TZ",
    "Rest", "rest_reason", "hours_since_prev_tipoff",
    "Distance_direct_km", "Distance_km", "Shift (hrs)",
    "Return Home", "Route", "Distance", "Distance_direct",
    "Direction (E/W)", "Flight Time", "Month", "Week",
    "d.Latitude", "d.Longitude"
  ];
  /* Contract B columns emitted by compute_travel_features() since the
   * 2026-12-12 afternoon increment. Optional so PR #7 exports without
   * them still render (with derivation fallbacks, see header). */
  var AIRBALL_OPTIONAL = [
    "venue_elevation_m", "elevation_change_m", "is_high_altitude_venue",
    "is_back_to_back", "is_three_in_four", "is_four_in_six",
    "games_in_prev_7d_incl", "games_in_prev_14d_incl",
    "games_in_next_7d_incl", "games_in_next_14d_incl",
    "back_to_backs_in_prev_14d",
    "cumulative_travel_km_7d", "cumulative_travel_km_14d",
    "opponent_rest_days", "rest_advantage_days", "rest_advantage_hours",
    "travel_advantage_km", "tz_advantage_hours", "rest_advantage_reason"
  ];
  var OPTIONAL_NUMERIC = AIRBALL_OPTIONAL.filter(function (c) {
    return c.indexOf("is_") !== 0 && c !== "rest_advantage_reason";
  });
  var OPTIONAL_BOOL = ["is_high_altitude_venue", "is_back_to_back",
    "is_three_in_four", "is_four_in_six"];
  var NUMERIC_COLS = ["Latitude", "Longitude", "Rest",
    "hours_since_prev_tipoff", "Distance_direct_km", "Distance_km",
    "Shift (hrs)", "Distance", "Distance_direct", "Flight Time",
    "Week", "d.Latitude", "d.Longitude"];
  var NULLABLE_NUMERIC = ["Latitude", "Longitude", "Rest",
    "hours_since_prev_tipoff", "Distance_direct_km", "Distance_km",
    "Shift (hrs)", "Distance", "Distance_direct", "Flight Time",
    "d.Latitude", "d.Longitude"];

  function AdapterError(errors, warnings) {
    var e = new Error("Road Trip Report data validation failed:\n- " +
      errors.join("\n- "));
    e.name = "AdapterError";
    e.errors = errors;
    e.warnings = warnings || [];
    return e;
  }

  function isNullish(v) { return v === null || v === undefined || v === ""; }
  /* R jsonlite serialises NULL / NA in some positions as {} rather
   * than null (seen live from airball_api /v1, 2026-12-22:
   * game_id_nba, source_snapshot_id, feature_null_reasons, model).
   * An empty object in a scalar slot means null, truthfully. */
  function denull(v) {
    return (v && typeof v === "object" && !Array.isArray(v) &&
      Object.keys(v).length === 0) ? null : v;
  }

  /* ---------- CSV parsing (R write.csv output) ---------- */
  function parseCSV(text) {
    var rows = [], row = [], field = "", inQuotes = false, i, c;
    text = String(text).replace(/^\uFEFF/, "");
    for (i = 0; i < text.length; i++) {
      c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else field += c;
      } else if (c === '"') inQuotes = true;
      else if (c === ",") { row.push(field); field = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(field); field = "";
        if (row.length > 1 || row[0] !== "") rows.push(row);
        row = [];
      } else field += c;
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    if (!rows.length) throw AdapterError(["CSV is empty."]);
    var header = rows[0].map(function (h) { return h.trim(); });
    /* R write.csv default adds a row-names column with empty header. */
    var dropFirst = header[0] === "";
    if (dropFirst) header = header.slice(1);
    return rows.slice(1).filter(function (r) {
      return r.some(function (v) { return v !== ""; });
    }).map(function (r) {
      if (dropFirst) r = r.slice(1);
      var obj = {};
      header.forEach(function (h, j) {
        var v = r[j] === undefined ? "" : r[j];
        obj[h] = (v === "" || v === "NA") ? null : v;
      });
      return obj;
    });
  }

  /* ---------- coercion helpers ---------- */
  function toNumber(v) {
    if (isNullish(v)) return null;
    if (typeof v === "number") return v;
    if (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v)))
      return Number(v);
    return NaN;
  }
  function toBool(v) {
    if (typeof v === "boolean") return v;
    if (v === "TRUE" || v === "true") return true;
    if (v === "FALSE" || v === "false") return false;
    return null;
  }
  function validTimeZone(tz) {
    if (!tz) return false;
    try { Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; }
    catch (e) { return false; }
  }
  function parseDateOnly(v) {
    /* R Date serialises as "2026-12-15" in CSV and JSON. */
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    var d = new Date(v + "T00:00:00Z");
    return isNaN(d) ? null : d;
  }
  function fmtDate(d) { return d.toISOString().slice(0, 10); }
  function addDays(d, n) {
    var x = new Date(d.getTime()); x.setUTCDate(x.getUTCDate() + n); return x;
  }

  /* ---------- airball feature-table validation ---------- */
  function validateAirballRows(rawRows, opts) {
    opts = opts || {};
    var errors = [], warnings = [];
    if (!Array.isArray(rawRows) || !rawRows.length)
      throw AdapterError(["Feature table is empty or not an array of rows."]);
    var cols = Object.keys(rawRows[0]);
    var missing = AIRBALL_REQUIRED.filter(function (c) {
      return cols.indexOf(c) === -1;
    });
    if (missing.length)
      errors.push("Schema drift: missing airball columns: " +
        missing.join(", ") + ". Expected the compute_travel_features() " +
        "output schema (see README).");
    var extra = cols.filter(function (c) {
      return AIRBALL_REQUIRED.indexOf(c) === -1 &&
        AIRBALL_OPTIONAL.indexOf(c) === -1;
    });
    if (extra.length)
      warnings.push("Ignoring unrecognised columns: " + extra.join(", "));

    var seen = {};
    var rows = rawRows.map(function (r, i) {
      var where = "row " + (i + 1);
      var out = {};
      AIRBALL_REQUIRED.forEach(function (c) { out[c] = r[c]; });

      /* IDs: strings, stable, at least one present. Real NBA ids are
       * 10 digits; sample ids must be flagged via opts.isSample.
       * hoopR fallback rows legitimately have game_id_nba = null and
       * only an ESPN id — that is provenance, not schema drift. */
      out.game_id_espn = isNullish(out.game_id_espn)
        ? null : String(out.game_id_espn);
      if (isNullish(out.game_id_nba)) {
        out.game_id_nba = null;
        if (!out.game_id_espn)
          errors.push(where + ": missing game_id_nba and game_id_espn " +
            "(at least one game ID is required; IDs are never optional).");
      } else {
        out.game_id_nba = String(out.game_id_nba);
        if (!opts.isSample && !/^\d{10}$/.test(out.game_id_nba))
          errors.push(where + ": game_id_nba '" + out.game_id_nba +
            "' is not a 10-digit NBA game id.");
        if (opts.isSample && out.game_id_nba.indexOf("SAMPLE-") !== 0)
          errors.push(where + ": sample rows must carry SAMPLE- game ids, got '" +
            out.game_id_nba + "'.");
      }
      var key = gameKey(out) + "|" + out.team_tricode;
      if (seen[key])
        errors.push(where + ": duplicate team-game row for " + key + ".");
      seen[key] = true;

      if (!/^[A-Z]{3}$/.test(String(out.team_tricode || "")) &&
          !(opts.isSample && out.team_tricode === "EXM"))
        errors.push(where + ": team_tricode '" + out.team_tricode +
          "' is not a 3-letter tricode.");
      if (out.Location !== "Home" && out.Location !== "Away")
        errors.push(where + ": Location must be Home/Away, got '" +
          out.Location + "'.");
      out.is_neutral_site = toBool(out.is_neutral_site);
      if (out.is_neutral_site === null)
        errors.push(where + ": is_neutral_site is not boolean.");

      /* Legacy sentinels are contract violations, not data. */
      if (out["W/L"] === "-" || out["W/L"] === "")
        errors.push(where + ": W/L sentinel '" + out["W/L"] +
          "' — unplayed games must be null/NA, not '-'.");
      else if (!isNullish(out["W/L"]) && out["W/L"] !== "W" && out["W/L"] !== "L")
        errors.push(where + ": W/L must be W, L or null, got '" + out["W/L"] + "'.");
      if (isNullish(out["W/L"])) out["W/L"] = null;

      NUMERIC_COLS.forEach(function (c) {
        var raw = out[c];
        if (typeof raw === "string" && (raw === "NA" || raw === "-"))
          errors.push(where + ": " + c + " carries sentinel string '" + raw +
            "' — export NA as JSON null / empty CSV field.");
        var n = toNumber(raw);
        if (isNaN(n))
          errors.push(where + ": " + c + " is not numeric: '" + raw + "'.");
        else if (n === null && NULLABLE_NUMERIC.indexOf(c) === -1)
          errors.push(where + ": " + c + " must not be null.");
        out[c] = n;
      });
      if (out.Rest !== null && out.Rest < 0)
        errors.push(where + ": Rest is negative (" + out.Rest + ").");
      if (out.Rest === null && isNullish(out.rest_reason))
        errors.push(where + ": Rest is null without rest_reason " +
          "(nulls always carry a reason).");
      if (out.Rest === 15 && out.rest_reason === "no_previous_game")
        errors.push(where + ": Rest = 15 with no_previous_game is the " +
          "legacy opener sentinel; opener Rest must be null.");
      ["Distance_km", "Distance_direct_km"].forEach(function (c) {
        if (out[c] !== null && out[c] < 0)
          errors.push(where + ": " + c + " is negative.");
      });
      if (out.Latitude !== null &&
          (out.Latitude < -90 || out.Latitude > 90))
        errors.push(where + ": Latitude out of range: " + out.Latitude);
      if (out.Longitude !== null &&
          (out.Longitude < -180 || out.Longitude > 180))
        errors.push(where + ": Longitude out of range: " + out.Longitude);
      if ((out.Latitude === null) !== (out.Longitude === null))
        errors.push(where + ": Latitude/Longitude must both be present or both null.");
      if (!isNullish(out.TZ) && !validTimeZone(out.TZ))
        errors.push(where + ": TZ '" + out.TZ + "' is not an IANA time zone.");
      if (isNullish(out.TZ)) out.TZ = null;

      /* Optional Contract B columns: coerce when present, keep
       * undefined when absent so fallbacks can tell the difference. */
      AIRBALL_OPTIONAL.forEach(function (c) {
        if (!(c in r)) { out[c] = undefined; return; }
        if (OPTIONAL_NUMERIC.indexOf(c) !== -1) {
          var n = toNumber(r[c]);
          if (isNaN(n))
            errors.push(where + ": " + c + " is not numeric: '" + r[c] + "'.");
          out[c] = n;
        } else if (OPTIONAL_BOOL.indexOf(c) !== -1) {
          out[c] = isNullish(r[c]) ? null : toBool(r[c]);
          if (!isNullish(r[c]) && out[c] === null)
            errors.push(where + ": " + c + " is not boolean.");
        } else {
          out[c] = isNullish(r[c]) ? null : String(r[c]);
        }
      });
      if (out.venue_elevation_m != null &&
          out.is_high_altitude_venue != null &&
          out.is_high_altitude_venue !== (out.venue_elevation_m >= 1500))
        errors.push(where + ": is_high_altitude_venue disagrees with " +
          "venue_elevation_m " + out.venue_elevation_m +
          " at the >= 1500 m convention.");
      var d = parseDateOnly(typeof out.Date === "string" ? out.Date.slice(0, 10) : out.Date);
      if (!d) errors.push(where + ": Date '" + out.Date + "' is not YYYY-MM-DD.");
      out._date = d;
      var tip = new Date(out.tipoff_utc);
      if (isNaN(tip))
        errors.push(where + ": tipoff_utc '" + out.tipoff_utc + "' does not parse.");
      out._tipoff = tip;
      return out;
    });
    if (errors.length) throw AdapterError(errors, warnings);
    return { rows: rows, warnings: warnings };
  }

  /* ---------- report building from airball rows ---------- */
  function buildReportFromAirball(rawRows, config) {
    config = config || {};
    var checked = validateAirballRows(rawRows, { isSample: !!config.isSample });
    var rows = checked.rows, warnings = checked.warnings.slice();
    var team = config.team;
    if (!team) throw AdapterError(["config.team (tricode) is required."]);
    var teamRows = rows.filter(function (r) { return r.team_tricode === team; })
      .sort(function (a, b) { return a._tipoff - b._tipoff; });
    if (!teamRows.length)
      throw AdapterError(["No rows for team '" + team + "' in feature table."]);

    var days = config.days || 14;
    var start = config.from ? parseDateOnly(config.from)
      : teamRows[0]._date;
    if (!start) throw AdapterError(["config.from must be YYYY-MM-DD."]);
    var end = addDays(start, days - 1);
    var inWindow = teamRows.filter(function (r) {
      return r._date >= start && r._date <= end;
    });
    if (!inWindow.length)
      throw AdapterError(["No " + team + " games in window " +
        fmtDate(start) + " +" + days + "d."]);
    var hasLookback = teamRows.some(function (r) { return r._date < start; });
    if (!hasLookback)
      warnings.push("No pre-window rows supplied: density counts and the " +
        "first game's rest/travel context may be truncated. Export the " +
        "full season (nba_travel() default) rather than a pre-filtered window.");

    /* Opponent rest via the opponent's own row for the same game.
     * Absent opponent row => rest advantage null + reason, never guessed. */
    var byGameTeam = {};
    rows.forEach(function (r) {
      byGameTeam[gameKey(r) + "|" + r.team_tricode] = r;
    });

    function density(row, windowDays) {
      var from = addDays(row._date, -(windowDays - 1));
      return teamRows.filter(function (r) {
        return r._date >= from && r._date <= row._date;
      }).length;
    }

    var games = inWindow.map(function (r) {
      var opp = byGameTeam[gameKey(r) + "|" + r.opponent_tricode];
      /* Prefer engine-emitted Contract B values; fall back to the
       * opponent-row join only for exports that predate them. */
      var oppRest = r.opponent_rest_days !== undefined
        ? r.opponent_rest_days : (opp ? opp.Rest : null);
      var restAdv = r.rest_advantage_days !== undefined
        ? r.rest_advantage_days
        : ((r.Rest !== null && oppRest !== null) ? r.Rest - oppRest : null);
      var hasAltitude = r.venue_elevation_m !== undefined ||
        r.is_high_altitude_venue !== undefined;
      var highAlt = r.is_high_altitude_venue !== undefined
        ? r.is_high_altitude_venue
        : (r.venue_elevation_m != null ? r.venue_elevation_m >= 1500 : null);
      return {
        game_id: displayGameId(r),
        game_id_nba: r.game_id_nba, game_id_espn: r.game_id_espn,
        date: fmtDate(r._date), tipoff_utc: r._tipoff.toISOString(),
        team: r.Team, team_tricode: r.team_tricode,
        opponent: r.Opponent, opponent_tricode: r.opponent_tricode,
        location: r.Location, is_neutral_site: r.is_neutral_site,
        city: r.City, venue: r.Venue,
        latitude: r.Latitude, longitude: r.Longitude, tz: r.TZ,
        rest_days: r.Rest, rest_reason: r.rest_reason || null,
        opponent_rest_days: oppRest,
        rest_advantage_days: restAdv,
        rest_advantage_reason: restAdv === null
          ? (r.rest_advantage_reason ||
             (opp ? "rest_unknown" : "opponent_row_missing")) : null,
        rest_advantage_hours: r.rest_advantage_hours !== undefined
          ? r.rest_advantage_hours : null,
        travel_advantage_km: r.travel_advantage_km !== undefined
          ? r.travel_advantage_km : null,
        tz_advantage_hours: r.tz_advantage_hours !== undefined
          ? r.tz_advantage_hours : null,
        hours_since_prev_tipoff: r.hours_since_prev_tipoff,
        travel_km: r.Distance_km,
        travel_mi: r.Distance_km === null ? null
          : Math.round(r.Distance_km * KM_TO_MI),
        travel_direct_km: r.Distance_direct_km,
        return_home: r["Return Home"],
        tz_shift_hours: r["Shift (hrs)"],
        tz_direction: r["Direction (E/W)"],
        route: r.Route,
        games_in_prev_7d_incl: r.games_in_prev_7d_incl !== undefined &&
            r.games_in_prev_7d_incl !== null
          ? r.games_in_prev_7d_incl : density(r, 7),
        games_in_prev_14d_incl: r.games_in_prev_14d_incl !== undefined &&
            r.games_in_prev_14d_incl !== null
          ? r.games_in_prev_14d_incl : density(r, 14),
        cumulative_travel_km_7d: r.cumulative_travel_km_7d !== undefined
          ? r.cumulative_travel_km_7d : null,
        cumulative_travel_km_14d: r.cumulative_travel_km_14d !== undefined
          ? r.cumulative_travel_km_14d : null,
        is_back_to_back: r.is_back_to_back !== undefined &&
            r.is_back_to_back !== null ? r.is_back_to_back : r.Rest === 0,
        is_three_in_four: r.is_three_in_four !== undefined &&
            r.is_three_in_four !== null
          ? r.is_three_in_four : density(r, 4) >= 3,
        is_four_in_six: r.is_four_in_six !== undefined
          ? r.is_four_in_six : null,
        venue_elevation_m: r.venue_elevation_m !== undefined
          ? r.venue_elevation_m : null,
        elevation_change_m: r.elevation_change_m !== undefined
          ? r.elevation_change_m : null,
        is_high_altitude_venue: highAlt,
        altitude_reason: highAlt === null
          ? (hasAltitude ? "venue_reference_missing"
                         : "not_in_airball_schema_yet") : null
      };
    });

    return finishReport({
      team: { tricode: team, name: teamRows[0].Team },
      window: { start_date: fmtDate(start), end_date: fmtDate(end), days: days },
      games: games,
      provenance: config.provenance || {},
      isSample: !!config.isSample,
      warnings: warnings
    });
  }

  /* ---------- Contract C payload (airball_api /v1) ---------- */
  function buildReportFromContractC(payload, config) {
    config = config || {};
    var errors = [], warnings = [];
    if (!payload || typeof payload !== "object")
      throw AdapterError(["Contract C payload is not an object."]);
    /* Live airball_api /v1 wraps the report: {data:{...}, meta:{...}}
     * with provenance in meta, caveats inside data. */
    if (payload.data && Array.isArray(payload.data.games)) {
      var meta = payload.meta || {};
      payload = Object.assign({}, payload.data, {
        provenance: {
          schema_version: denull(meta.schema_version),
          feature_set_version: denull(meta.feature_set_version),
          venue_table_version: denull(meta.venue_table_version),
          source_snapshot_id: denull(meta.source_snapshot_id),
          computed_at: denull(meta.generated_at),
          airball_version: denull(meta.airball_version),
          api_version: denull(meta.api_version),
          data_source: denull(meta.data_source),
          is_provisional: denull(meta.is_provisional)
        }
      });
    }
    ["provenance", "team", "window", "games", "caveats"].forEach(function (k) {
      if (!(k in payload)) errors.push("Contract C payload missing '" + k + "'.");
    });
    if (errors.length) throw AdapterError(errors);
    var prov = payload.provenance || {};
    ["schema_version", "feature_set_version", "venue_table_version",
     "computed_at"].forEach(function (k) {
      if (isNullish(prov[k]))
        errors.push("provenance." + k + " is missing (provenance is mandatory).");
    });
    if (isNullish(prov.source_snapshot_id))
      warnings.push("provenance.source_snapshot_id is null in this " +
        "payload — the API is not stamping a snapshot id yet.");
    if (!Array.isArray(payload.games) || !payload.games.length)
      errors.push("No games in this window. It may fall in the off-season or before the schedule starts — try a date inside the season (roughly October to April).");
    /* Live /v1 games carry no venue coordinates; legs carry
     * to_lat/to_lon keyed by arrive_for_game_id. Join truthfully;
     * a game with no leg keeps null coordinates. */
    var legByGame = {};
    (payload.legs || []).forEach(function (l) {
      legByGame[String(l.arrive_for_game_id)] = l;
    });
    var games = (payload.games || []).map(function (g, i) {
      Object.keys(g).forEach(function (k) { g[k] = denull(g[k]); });
      var leg = legByGame[String(g.game_id)] || {};
      var where = "games[" + i + "]";
      ["game_id", "tipoff_utc", "game_date_local", "team", "opponent",
       "rest_days_calendar", "travel_distance_km",
       "tz_offset_change_hours"].forEach(function (k) {
        if (!(k in g)) errors.push(where + " missing Contract B field '" + k + "'.");
      });
      if (isNullish(g.game_id))
        errors.push(where + ": missing game_id.");
      if (g.model)
        warnings.push(where + ": model block present but ignored — " +
          "Road Trip Report v1 is schedule/load only, no win probability.");
      return {
        /* /v1 game_id falls back to the ESPN id on fallback rows;
         * never relabel it as an NBA id. */
        game_id: String(g.game_id),
        game_id_nba: g.game_id_nba || null,
        game_id_espn: g.game_id_espn || null,
        date: g.game_date_local, tipoff_utc: g.tipoff_utc,
        team: g.team, team_tricode: g.team,
        opponent: g.opponent, opponent_tricode: g.opponent,
        location: g.is_home ? "Home" : "Away",
        is_neutral_site: !!g.is_neutral_site,
        city: g.venue_city || null, venue: g.venue_name || null,
        latitude: g.venue_lat != null ? g.venue_lat : (leg.to_lat != null ? leg.to_lat : null),
        longitude: g.venue_lon != null ? g.venue_lon : (leg.to_lon != null ? leg.to_lon : null),
        tz: g.venue_tz || null,
        rest_days: g.rest_days_calendar,
        rest_reason: (g.feature_null_reasons || {}).rest_days_calendar || null,
        opponent_rest_days: (g.rest_days_calendar != null &&
          g.rest_advantage_days != null)
          ? g.rest_days_calendar - g.rest_advantage_days : null,
        rest_advantage_days: g.rest_advantage_days != null
          ? g.rest_advantage_days : null,
        rest_advantage_reason: g.rest_advantage_days == null
          ? "not_in_payload" : null,
        hours_since_prev_tipoff: g.hours_since_prev_tipoff != null
          ? g.hours_since_prev_tipoff : null,
        travel_km: g.travel_distance_km,
        travel_mi: g.travel_distance_km === null ? null
          : Math.round(g.travel_distance_km * KM_TO_MI),
        travel_direct_km: g.travel_distance_km,
        return_home: null,
        tz_shift_hours: g.tz_offset_change_hours,
        tz_direction: g.tz_direction || null,
        route: null,
        games_in_prev_7d_incl: g.games_in_prev_7d_incl != null
          ? g.games_in_prev_7d_incl : null,
        games_in_prev_14d_incl: g.games_in_prev_14d_incl != null
          ? g.games_in_prev_14d_incl : null,
        is_back_to_back: !!g.is_back_to_back,
        is_three_in_four: !!g.is_three_in_four,
        is_four_in_six: g.is_four_in_six != null ? !!g.is_four_in_six : null,
        travel_advantage_km: g.travel_advantage_km != null
          ? g.travel_advantage_km : null,
        tz_advantage_hours: g.tz_advantage_hours != null
          ? g.tz_advantage_hours : null,
        venue_elevation_m: g.venue_elevation_m != null
          ? g.venue_elevation_m : null,
        elevation_change_m: g.elevation_change_m != null
          ? g.elevation_change_m : null,
        is_high_altitude_venue: g.is_high_altitude_venue != null
          ? g.is_high_altitude_venue : null,
        altitude_reason: g.is_high_altitude_venue == null
          ? "not_in_payload" : null
      };
    });
    if (errors.length) throw AdapterError(errors, warnings);
    return finishReport({
      team: { tricode: payload.team, name: payload.team },
      window: payload.window,
      games: games,
      provenance: prov,
      caveats: payload.caveats,
      isSample: !!config.isSample,
      warnings: warnings
    });
  }

  /* ---------- shared summary / pinch points / timeline ---------- */
  function finishReport(r) {
    var games = r.games.slice().sort(function (a, b) {
      return a.tipoff_utc < b.tipoff_utc ? -1 : 1;
    });
    /* Totals are never partial sums (feature dictionary §5.6/§7, same
     * discipline as cumulative travel): if any in-scope leg is missing
     * the total is null + incomplete_window. A season opener
     * (rest_reason "no_previous_game") has no inbound leg, so it is
     * out of scope rather than a missing leg — otherwise every season
     * total would be null by construction. */
    function legTotal(field) {
      var legs = games.filter(function (g) {
        return g.rest_reason !== "no_previous_game";
      });
      var incomplete = legs.some(function (g) { return g[field] == null; });
      return {
        incomplete: incomplete,
        value: incomplete ? null : legs.reduce(function (s, g) {
          return s + g[field];
        }, 0)
      };
    }
    var travel = legTotal("travel_km");
    var tz = legTotal("tz_shift_hours");
    var restAdvs = games.map(function (g) { return g.rest_advantage_days; })
      .filter(function (v) { return v !== null; });
    var start = parseDateOnly(r.window.start_date);
    var timeline = [];
    for (var i = 0; i < r.window.days; i++) {
      var d = addDays(start, i), ds = fmtDate(d);
      var g = games.filter(function (x) { return x.date === ds; })[0];
      timeline.push({
        date: ds, day_index: i + 1,
        type: g ? "game" : "rest",
        label: g ? (g.location === "Home" ? "vs " : "@ ") +
          g.opponent_tricode + (g.is_back_to_back ? " B2B" : "")
          : "Rest",
        game_id: g ? (g.game_id || displayGameId(g)) : null,
        game_id_nba: g ? g.game_id_nba : null
      });
    }
    /* Pinch-point thresholds are Contract C constants (data-contracts §5.2). */
    var pinch = [];
    games.forEach(function (g) {
      function add(type, detail) {
        pinch.push({ type: type,
          game_id: g.game_id || displayGameId(g),
          game_id_nba: g.game_id_nba,
          date: g.date, detail: detail });
      }
      if (g.is_back_to_back)
        add("back_to_back", "Back-to-back at " + (g.city || g.opponent) + ".");
      if (g.is_three_in_four)
        add("three_in_four", "3rd game in 4 nights (" + g.date + ").");
      if (g.is_four_in_six === true)
        add("four_in_six", "4th game in 6 nights (" + g.date + ").");
      if (g.rest_advantage_days !== null && g.rest_advantage_days <= -2)
        add("rest_disadvantage_2plus",
          "Rest " + g.rest_advantage_days + " days vs opponent.");
      if (g.tz_shift_hours !== null && g.tz_shift_hours >= 2)
        add("eastward_shift_2plus",
          "Eastward shift of " + g.tz_shift_hours + "h into this game.");
      if (g.travel_km !== null && g.travel_km >= 2500)
        add("long_haul_leg_2500km_plus",
          "Inbound leg " + Math.round(g.travel_km) + " km venue-to-venue.");
      if (g.is_high_altitude_venue === true)
        add("high_altitude", "High-altitude venue (" + (g.city || "") + ").");
    });
    var caveats = (r.caveats || []).slice();
    caveats.push("Travel distances are great-circle venue-to-venue " +
      "proxies, not flight routings or door-to-door travel.");
    caveats.push("Schedule features describe external load only — not " +
      "minutes, injuries, sleep or individual response.");
    if (travel.incomplete)
      caveats.push("Total travel is unavailable: at least one inbound " +
        "leg in this window is missing, and a partial sum is never " +
        "presented as complete (incomplete_window).");
    if (games.some(function (g) {
          return g.altitude_reason === "not_in_airball_schema_yet"; }))
      caveats.push("Altitude exposure is not in this airball export; " +
        "high-altitude pinch points cannot be flagged for it.");
    else if (games.some(function (g) { return g.altitude_reason; }))
      caveats.push("Venue elevation is missing for at least one game " +
        "(e.g. a neutral site outside the venue table); altitude is " +
        "reported as unavailable there, never borrowed from the home arena.");
    if (r.isSample)
      caveats.unshift("SAMPLE DATA: fixtures and values are fictionalised " +
        "and must not be used for planning.");
    return {
      schema_version: SCHEMA_VERSION,
      is_sample: !!r.isSample,
      team: r.team,
      window: r.window,
      summary: {
        games_count: games.length,
        home_games: games.filter(function (g) {
          return g.location === "Home"; }).length,
        away_games: games.filter(function (g) {
          return g.location === "Away"; }).length,
        back_to_backs_count: games.filter(function (g) {
          return g.is_back_to_back; }).length,
        total_travel_km: travel.value === null ? null
          : Math.round(travel.value * 10) / 10,
        total_travel_mi: travel.value === null ? null
          : Math.round(travel.value * KM_TO_MI),
        total_travel_incomplete: travel.incomplete,
        total_travel_null_reason: travel.incomplete
          ? "incomplete_window" : null,
        net_tz_shift_hours: tz.value,
        net_tz_shift_incomplete: tz.incomplete,
        net_tz_shift_null_reason: tz.incomplete
          ? "incomplete_window" : null,
        min_rest_days: (function () {
          var rests = games.map(function (g) { return g.rest_days; })
            .filter(function (v) { return v !== null && v !== undefined; });
          return rests.length ? Math.min.apply(null, rests) : null;
        })(),
        worst_rest_advantage_days: restAdvs.length
          ? Math.min.apply(null, restAdvs) : null,
        non_game_days: timeline.filter(function (d) {
          return d.type === "rest"; }).length
      },
      games: games,
      pinch_points: pinch,
      timeline: timeline,
      caveats: caveats,
      provenance: r.provenance || {},
      warnings: r.warnings || []
    };
  }

  /* ---------- entry point: detect input shape ---------- */
  function buildReport(input, config) {
    config = config || {};
    if (typeof input === "string") {
      var trimmed = input.trim();
      if (trimmed.charAt(0) === "{" || trimmed.charAt(0) === "[")
        input = JSON.parse(trimmed);
      else
        return buildReportFromAirball(parseCSV(input), config);
    }
    if (Array.isArray(input))
      return buildReportFromAirball(input, config);
    if (input && (Array.isArray(input.games) ||
        (input.data && Array.isArray(input.data.games))))
      return buildReportFromContractC(input, config);
    if (input && Array.isArray(input.rows))
      return buildReportFromAirball(input.rows,
        Object.assign({}, config,
          { provenance: input.provenance || config.provenance }));
    throw AdapterError(["Unrecognised input shape: expected an airball " +
      "feature-table array, {rows:[...]}, a Contract C payload, or CSV text."]);
  }


  /* ---------- URL state, sleep estimate, league ranks ---------- */
  var REPORT_TEAMS = ["ATL","BOS","BKN","CHA","CHI","CLE","DAL","DEN",
    "DET","GSW","HOU","IND","LAC","LAL","MEM","MIA","MIL","MIN","NOP",
    "NYK","OKC","ORL","PHI","PHX","POR","SAC","SAS","TOR","UTA","WAS"];
  var REPORT_MODES = ["api","sample","file","url"];
  /* Parse ?team=&from=&days=&mode=&data= . Invalid values are
   * reported in `problems` and replaced with defaults visibly by
   * the caller — never silently. `today` is injectable for tests. */
  function parseReportParams(search, today) {
    var q = new URLSearchParams(search || "");
    var problems = [];
    var team = (q.get("team") || "LAL").toUpperCase();
    if (REPORT_TEAMS.indexOf(team) < 0) {
      problems.push("Unknown team '" + q.get("team") + "' in the link; showing LAL.");
      team = "LAL";
    }
    var from = q.get("from") || today || null;
    if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) {
      problems.push("Start date '" + from + "' is not YYYY-MM-DD; using today.");
      from = today || null;
    } else if (from) {
      var d = new Date(from + "T00:00:00Z");
      if (isNaN(d) || d.toISOString().slice(0,10) !== from) {
        problems.push("Start date '" + from + "' is not a real date; using today.");
        from = today || null;
      }
    }
    var daysRaw = q.get("days");
    var days = daysRaw === null ? 14 : Number(daysRaw);
    if (!Number.isInteger(days) || days < 7 || days > 31) {
      problems.push("Window '" + daysRaw + "' days is outside 7-31; using 14.");
      days = 14;
    }
    var mode = (q.get("mode") || "api").toLowerCase();
    if (REPORT_MODES.indexOf(mode) < 0) {
      problems.push("Unknown source '" + q.get("mode") + "'; using the live API.");
      mode = "api";
    }
    var players = [];
    var rawPlayers = q.get("players") || q.get("player") || "";
    rawPlayers.split(",").forEach(function (id) {
      id = id.trim();
      if (!id) return;
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) {
        problems.push("Player id '" + id + "' in the link is not " +
          "valid; it was dropped from the comparison.");
        return;
      }
      if (players.indexOf(id) < 0 && players.length < 4) players.push(id);
    });
    return { team: team, from: from, days: days, mode: mode,
             player: players[0] || null, players: players,
             data: q.get("data") || null, problems: problems };
  }
  function reportParamsToSearch(s) {
    var q = new URLSearchParams();
    q.set("team", s.team);
    if (s.from) q.set("from", s.from);
    q.set("days", String(s.days));
    var plist = s.players && s.players.length ? s.players
      : (s.player ? [s.player] : []);
    if (plist.length) q.set("players", plist.join(","));
    if (s.mode && s.mode !== "api") q.set("mode", s.mode);
    if (s.mode === "url" && s.data) q.set("data", s.data);
    return "?" + q.toString();
  }
  /* Earliest realistic sleep after a game. Assumptions, stated on
   * the page: 2.5h game from tip-off; 1h postgame (treatment,
   * media, transfer) before hotel or departure; if the next game
   * is at a different venue (>50 km leg), flight at 750 km/h
   * great-circle plus 0.75h ground time at the far end. Returns
   * null when tip-off is unknown. `next` is the following game in
   * the window or null (last game: hotel in the same city). */
  var SLEEP_ASSUMPTIONS = { game_hours: 2.5, postgame_hours: 1,
    flight_kmh: 750, ground_hours: 0.75, travel_threshold_km: 50 };
  function sleepEstimate(game, next) {
    if (!game || !game.tipoff_utc) return null;
    var tip = new Date(game.tipoff_utc);
    if (isNaN(tip)) return null;
    var a = SLEEP_ASSUMPTIONS;
    var hours = a.game_hours + a.postgame_hours;
    var travels = !!(next && next.travel_km !== null &&
      next.travel_km !== undefined && next.travel_km > a.travel_threshold_km);
    if (travels) hours += next.travel_km / a.flight_kmh + a.ground_hours;
    var when = new Date(tip.getTime() + hours * 3600000);
    return { iso: when.toISOString(), travels: travels,
             tz: (travels && next.tz) ? next.tz : (game.tz || null),
             city: travels ? (next.city || null) : (game.city || null) };
  }
  /* Rank one team's window summary against the league's (array of
   * {team, summary}). Rank 1 = hardest: most travel, most games,
   * most back-to-backs, least minimum rest. Ties share the better
   * rank (competition ranking). Null values are unranked, and the
   * field size counts only ranked teams. */
  function leagueRanks(rows, team) {
    var defs = [
      ["total_travel_km", -1], ["games_count", -1],
      ["back_to_backs_count", -1], ["min_rest_days", 1]
    ];
    var out = {};
    defs.forEach(function (def) {
      var key = def[0], dir = def[1];
      var vals = rows.filter(function (r) {
        return r.summary && r.summary[key] !== null &&
               r.summary[key] !== undefined &&
               typeof r.summary[key] === "number";
      });
      var mine = null;
      vals.forEach(function (r) { if (r.team === team) mine = r.summary[key]; });
      if (mine === null) { out[key] = null; return; }
      var harder = vals.filter(function (r) {
        return dir < 0 ? r.summary[key] > mine : r.summary[key] < mine;
      }).length;
      var sorted = vals.map(function (r) { return r.summary[key]; })
        .sort(function (a, b) { return a - b; });
      out[key] = { value: mine, rank: harder + 1, of: vals.length,
        median: sorted.length % 2
          ? sorted[(sorted.length - 1) / 2]
          : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2,
        hardest_team: vals.slice().sort(function (a, b) {
          return dir < 0 ? b.summary[key] - a.summary[key]
                         : a.summary[key] - b.summary[key];
        })[0].team,
        min: sorted[0], max: sorted[sorted.length - 1],
        values: vals.map(function (r) {
          return { team: r.team, value: r.summary[key] };
        }) };
    });
    return out;
  }


  /* Adjacent windows of the same length, for before/after context.
   * Pure date arithmetic on ISO dates (UTC, no DST surprises). */
  function adjacentWindows(from, days) {
    function shift(iso, n) {
      var d = new Date(iso + "T00:00:00Z");
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    }
    return {
      previous: { from: shift(from, -days),
                  to: shift(from, -1), days: days },
      current: { from: from, to: shift(from, days - 1), days: days },
      next: { from: shift(from, days),
              to: shift(from, 2 * days - 1), days: days }
    };
  }
  /* Shape a /v1 player payload ({data, meta}) for rendering.
   * R jsonlite nulls arrive as {}; denull them. Unknown stays
   * null, never 0. Throws AdapterError on a malformed payload. */
  function shapePlayerPayload(payload) {
    if (!payload || !payload.data || !payload.data.player ||
        !payload.data.summary || !Array.isArray(payload.data.games))
      throw AdapterError(["Player payload is malformed: expected " +
        "{data:{player, summary, games[]}}."]);
    var d = payload.data;
    function clean(o) {
      if (Array.isArray(o)) return o.map(clean);
      if (o && typeof o === "object") {
        if (!Object.keys(o).length) return null;
        var out = {};
        Object.keys(o).forEach(function (k) { out[k] = clean(o[k]); });
        return out;
      }
      return o;
    }
    d = clean(d);
    d.caveats = d.caveats || [];
    d.legs = d.legs || [];
    d.pinch_points = d.pinch_points || [];
    d.teams_in_window = d.teams_in_window || [];
    return d;
  }
  /* Shape the roster payload into picker rows. */
  function shapeRosterPayload(payload) {
    if (!payload || !payload.data ||
        !Array.isArray(payload.data.players))
      throw AdapterError(["Roster payload is malformed: expected " +
        "{data:{players[]}}."]);
    return payload.data.players.map(function (r) {
      return { player_id: String(r.player_id), player: r.player,
        last_game_date: denull(r.last_game_date),
        games_played_season: denull(r.games_played_season),
        minutes_total_season: denull(r.minutes_total_season) };
    }).filter(function (r) { return r.player_id && r.player; });
  }

  /* Shape the bulk all-players payload. Nulls stay null. */
  function shapeBulkPlayersPayload(payload) {
    if (!payload || !payload.data ||
        !Array.isArray(payload.data.players))
      throw AdapterError(["Bulk players payload is malformed: " +
        "expected {data:{players[]}}."]);
    var d = payload.data;
    function n(v) { var x = denull(v); return typeof x === "number" ? x : null; }
    return {
      team: d.team, window: d.window || null,
      logs_through: denull(d.logs_through),
      team_summary: d.team_summary || {},
      caveats: d.caveats || [],
      injuries_meta: d.injuries || null,
      players: d.players.map(function (r) {
        return {
          player_id: String(r.player_id), player: r.player,
          games_played: n(r.games_played),
          team_games: n(r.team_games),
          minutes_total: n(r.minutes_total),
          minutes_per_game: n(r.minutes_per_game),
          back_to_backs_played: n(r.back_to_backs_played),
          min_player_rest_days: n(r.min_player_rest_days),
          player_travel_km: n(r.player_travel_km),
          player_travel_incomplete: !!r.player_travel_incomplete,
          games_played_season: n(r.games_played_season),
          minutes_total_season: n(r.minutes_total_season),
          last_game_date: denull(r.last_game_date),
          injuries: Array.isArray(r.injuries) ? r.injuries.map(function (x) {
            return { date: denull(x.date), type: denull(x.type),
              description: denull(x.description),
              status: denull(x.status),
              ongoing_at_window_start: !!x.ongoing_at_window_start };
          }) : []
        };
      }).filter(function (r) { return r.player_id && r.player; })
    };
  }

  var api = {
    SCHEMA_VERSION: SCHEMA_VERSION,
    AIRBALL_REQUIRED_COLUMNS: AIRBALL_REQUIRED,
    AIRBALL_OPTIONAL_COLUMNS: AIRBALL_OPTIONAL,
    AdapterError: AdapterError,
    parseCSV: parseCSV,
    validateAirballRows: validateAirballRows,
    buildReport: buildReport,
    buildReportFromAirball: buildReportFromAirball,
    buildReportFromContractC: buildReportFromContractC,
    parseReportParams: parseReportParams,
    reportParamsToSearch: reportParamsToSearch,
    sleepEstimate: sleepEstimate,
    SLEEP_ASSUMPTIONS: SLEEP_ASSUMPTIONS,
    leagueRanks: leagueRanks,
    adjacentWindows: adjacentWindows,
    shapePlayerPayload: shapePlayerPayload,
    shapeRosterPayload: shapeRosterPayload,
    shapeBulkPlayersPayload: shapeBulkPlayersPayload,
    REPORT_TEAMS: REPORT_TEAMS
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.RoadTripAdapter = api;
})(typeof window !== "undefined" ? window : globalThis);

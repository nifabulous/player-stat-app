"""Stable, sparse feature extraction shared by challenger training folds."""

import math


def number(value):
    try:
        if value in (None, ""):
            return None
        result = float(value)
        return result if math.isfinite(result) else None
    except (TypeError, ValueError):
        return None


def mean(values, default=0.0):
    clean = [value for value in values if value is not None]
    return sum(clean) / len(clean) if clean else default


def standard_deviation(values, default=0.0):
    clean = [value for value in values if value is not None]
    if len(clean) < 2:
        return default
    average = mean(clean)
    return math.sqrt(sum((value - average) ** 2 for value in clean) / len(clean))


def market_feature_names(rows):
    names = set()
    for row in rows:
        names.update(str(key) for key in ((row.get("featureSnapshot") or {}).get("markets") or {}).keys())
    return sorted(names)


def feature_vector(row, market_names_override=None):
    snapshot = row.get("featureSnapshot") or {}
    recent = snapshot.get("recent") or []
    names, values = [], []

    def add(name, value):
        names.append(name)
        values.append(float(value) if number(value) is not None else 0.0)

    add("recent_games", snapshot.get("recentGames"))
    for key in ("minutes", "points", "rebounds", "assists", "threes", "turnovers", "blocks", "pointsRebounds", "pra", "assistsRebounds", "stealsBlocks", "firstQuarterPoints", "personalFouls"):
        series = [number(line.get(key)) for line in recent]
        add(f"recent_{key}_mean", mean(series)); add(f"recent_{key}_std", standard_deviation(series)); add(f"recent_{key}_last", series[0] if series else 0)

    team_context = snapshot.get("teamContext") or {}
    for prefix in ("team", "opponent"):
        context = team_context.get(prefix) or {}
        for key in ("games", "pointsPerGame", "pointsAllowedPerGame", "attackRank", "defenseRank", "gamesWithPossessions", "possessionsPerGame", "pace", "offensiveRating", "defensiveRating", "turnoverRate", "trueShooting", "threePointRate"):
            add(f"{prefix}_{key}", context.get(key))

    opportunity = snapshot.get("opportunity") or {}
    for name, value in (("opportunity_days_rest", opportunity.get("daysRest")), ("opportunity_back_to_back", 1 if opportunity.get("backToBack") else 0), ("opportunity_home", 1 if opportunity.get("homeAway") == "home" else 0), ("opportunity_away", 1 if opportunity.get("homeAway") == "away" else 0), ("opportunity_starter_rate", opportunity.get("starterRate")), ("opportunity_recent_minutes_mean", opportunity.get("recentMinutesMean")), ("opportunity_last_three_minutes_mean", opportunity.get("lastThreeMinutesMean")), ("opportunity_minutes_trend", opportunity.get("minutesTrend")), ("opportunity_games_read", opportunity.get("gamesRead"))):
        add(name, value)

    history = snapshot.get("opponentHistory") or {}
    add("opponent_history_games", history.get("games"))
    for key in ("points", "rebounds", "assists", "threes", "turnovers", "blocks", "pointsRebounds", "pra", "assistsRebounds", "stealsBlocks", "firstQuarterPoints", "personalFouls"):
        add(f"opponent_history_{key}", (history.get("averages") or {}).get(key))

    prior = snapshot.get("historicalPrior") or {}
    for name, value in (("historical_prior_weight", prior.get("weight")), ("historical_prior_games", prior.get("games")), ("historical_prior_minutes_per_game", prior.get("minutesPerGame"))): add(name, value)
    for key in ("points", "rebounds", "assists", "threes"): add(f"historical_{key}_per_minute", (prior.get("rates") or {}).get(key))
    add("historical_prior_team_matched", 1 if prior.get("teamMatched") else 0)

    availability = snapshot.get("availability") or {}
    status, starter = availability.get("status"), availability.get("starterStatus")
    for value in ("available", "questionable", "out"): add(f"availability_{value}", 1 if status == value else 0)
    for value in ("confirmed", "projected", "not_expected"): add(f"starter_{value}", 1 if starter == value else 0)
    for name in ("freshnessHours", "freshnessScore"): add(f"availability_{name}", availability.get(name))
    add("availability_isFresh", 1 if availability.get("isFresh") else 0)

    markets = snapshot.get("markets") or {}
    add("recommended_market_count", len(snapshot.get("recommendedMarkets") or []))
    for market_name in (market_names_override if market_names_override is not None else sorted(markets)):
        market = markets.get(market_name) or {}
        safe_name = "".join(character if character.isalnum() else "_" for character in str(market_name)).strip("_")
        if not safe_name: continue
        add(f"market_{safe_name}_line", market.get("line")); add(f"market_{safe_name}_stale", 1 if market.get("stale") else 0); add(f"market_{safe_name}_ageHours", market.get("ageHours"))
        for side in ("over", "under"):
            comparison = market.get(side) or {}
            for suffix in ("probability", "edge", "ev"): add(f"market_{safe_name}_{side}_{suffix}", comparison.get({"probability": "modelProbability", "edge": "edge", "ev": "expectedValue"}[suffix]))

    game_market = snapshot.get("gameMarkets") or {}
    add("game_market_available", 1 if game_market.get("available") else 0); add("game_market_overround", game_market.get("overround"))
    for side in ("home", "away"):
        quote = game_market.get(side) or {}
        for key in ("odds", "impliedProbability", "fairProbability"): add(f"game_market_{side}_{key}", quote.get(key))
    total = game_market.get("total") or {}
    add("game_market_total_line", total.get("line"))
    for side in ("over", "under"): add(f"game_market_total_{side}_odds", (total.get(side) or {}).get("odds"))
    team_market = snapshot.get("teamMarkets") or {}
    add("team_market_line", team_market.get("line"))
    for side in ("over", "under"): add(f"team_market_{side}_odds", (team_market.get(side) or {}).get("odds"))

    absence = snapshot.get("teammateAbsence") or {}
    add("teammate_absence_out_count", absence.get("outCount"))
    add("teammate_absence_missing_minutes", absence.get("missingMinutes"))
    add("teammate_absence_minutes_factor", absence.get("minutesFactor") if absence.get("minutesFactor") is not None else 1.0)
    add("teammate_absence_usage_factor", absence.get("usageFactor") if absence.get("usageFactor") is not None else 1.0)
    return names, values


def stable_feature_vectors(rows):
    rows = list(rows or [])
    names = market_feature_names(rows)
    return ([], []) if not rows else (feature_vector(rows[0], names)[0], [feature_vector(row, names)[1] for row in rows])

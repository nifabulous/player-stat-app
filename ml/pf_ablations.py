"""Small, explicit PF model ablations used by the research workflow."""

from __future__ import annotations

from typing import Any

try:
    from ml.pf_specialist import score_pf_player
except ModuleNotFoundError:  # direct script invocation
    from pf_specialist import score_pf_player


def score_variants(history: list[dict[str, float]], **kwargs: Any) -> dict[str, dict[str, Any]]:
    return {
        "season_average_poisson": score_pf_player(history, model="poisson", foul_rate_half_life=10_000, **kwargs),
        "rolling_10_poisson": score_pf_player(history[-10:], model="poisson", foul_rate_half_life=10_000, **kwargs),
        "weighted_shrunk_bounded": score_pf_player(history, model="bounded-negative-binomial", **kwargs),
        "negative_binomial": score_pf_player(history, model="negative-binomial", **kwargs),
    }


def evaluate_prior_minutes_grid(history: list[dict[str, float]], priors: tuple[float, ...] = (120.0, 240.0, 360.0)) -> dict[float, dict[str, Any]]:
    return {prior: score_pf_player(history, prior_minutes=prior) for prior in priors}


__all__ = ["evaluate_prior_minutes_grid", "score_variants"]

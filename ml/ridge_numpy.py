"""Optional NumPy acceleration for the standard-library challenger."""

import numpy as np


def fit_ridge_numpy(features, targets, alpha):
    try:
        matrix = np.asarray(features, dtype=np.float64)
        target = np.asarray(targets, dtype=np.float64)
        means = matrix.mean(axis=0)
        scales = np.where(matrix.std(axis=0) > 0, matrix.std(axis=0), 1.0)
        design = np.column_stack((np.ones(len(matrix)), (matrix - means) / scales))
        gram = design.T @ design
        gram[1:, 1:] += float(alpha) * np.eye(len(means))
        weights = np.linalg.solve(gram, design.T @ target)
        return {"means": means.tolist(), "scales": scales.tolist(), "weights": weights.tolist()}
    except (np.linalg.LinAlgError, ValueError, TypeError):
        return None

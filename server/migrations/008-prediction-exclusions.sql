-- A forecast whose inputs were wrong (for example two players fused into one record) stays in the
-- ledger for audit but is excluded from every metric, training export and player history.
ALTER TABLE player_predictions ADD COLUMN excluded_reason TEXT;

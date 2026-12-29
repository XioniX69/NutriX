-- Only applied to the isolated QA database.
CREATE TABLE IF NOT EXISTS test_pro_grants (
    tg_id INTEGER PRIMARY KEY,
    tx_id TEXT NOT NULL UNIQUE,
    charge_id TEXT NOT NULL UNIQUE,
    pro_until INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS test_single_invoice ON payment_transactions(tg_id)
WHERE provider = 'test_stars' AND status IN ('pending', 'approved');

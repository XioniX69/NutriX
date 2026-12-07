-- Доступ администратора отделён от оплаченных подписок и не перезаписывает их.
CREATE TABLE IF NOT EXISTS pro_access_overrides (
  tg_id INTEGER PRIMARY KEY,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  updated_at INTEGER NOT NULL,
  updated_by INTEGER NOT NULL
);
-- tg_id = 0: общий доступ. Положительные ID: индивидуальные выдачи.

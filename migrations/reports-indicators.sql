-- Creates tables for branch-scoped custom report indicators (e.g. Mặt bằng, Điện nước)
-- and persisted system targets per branch & month.

CREATE TABLE IF NOT EXISTS report_indicators (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  month TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'EXPENSE' CHECK (kind IN ('EXPENSE', 'INCOME', 'INFO')),
  actual NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (actual >= 0),
  target NUMERIC(14, 2) CHECK (target IS NULL OR target >= 0),
  note TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS report_indicators_branch_month_name_unique
  ON report_indicators (branch_id, month, LOWER(name));

CREATE TABLE IF NOT EXISTS report_system_targets (
  branch_id TEXT NOT NULL,
  month TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  target NUMERIC(14, 2) NOT NULL CHECK (target >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, month, metric_key)
);

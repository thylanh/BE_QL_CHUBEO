-- Run to ensure branch management columns and unique indexes exist.
ALTER TABLE branches
  ADD COLUMN IF NOT EXISTS code TEXT,
  ADD COLUMN IF NOT EXISTS address TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS manager_name TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS table_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_headquarters BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

UPDATE branches
SET code = 'BR-' || UPPER(SUBSTR(REPLACE(id::TEXT, '-', ''), 1, 8))
WHERE code IS NULL OR BTRIM(code) = '';

UPDATE branches
SET status = 'ACTIVE'
WHERE status IS NULL OR status NOT IN ('ACTIVE', 'INACTIVE');

UPDATE branches
SET address = ''
WHERE address IS NULL;

UPDATE branches
SET phone = ''
WHERE phone IS NULL;

UPDATE branches
SET created_at = NOW()
WHERE created_at IS NULL;

UPDATE branches
SET updated_at = NOW()
WHERE updated_at IS NULL;

ALTER TABLE branches
  ALTER COLUMN code SET NOT NULL,
  ALTER COLUMN address SET DEFAULT '',
  ALTER COLUMN address SET NOT NULL,
  ALTER COLUMN phone SET DEFAULT '',
  ALTER COLUMN phone SET NOT NULL,
  ALTER COLUMN status SET DEFAULT 'ACTIVE',
  ALTER COLUMN status SET NOT NULL,
  ALTER COLUMN table_count SET DEFAULT 0,
  ALTER COLUMN table_count SET NOT NULL,
  ALTER COLUMN is_headquarters SET DEFAULT FALSE,
  ALTER COLUMN is_headquarters SET NOT NULL,
  ALTER COLUMN created_at SET DEFAULT NOW(),
  ALTER COLUMN created_at SET NOT NULL,
  ALTER COLUMN updated_at SET DEFAULT NOW(),
  ALTER COLUMN updated_at SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS branches_code_unique
  ON branches (LOWER(code));

CREATE UNIQUE INDEX IF NOT EXISTS branches_one_headquarters_unique
  ON branches (is_headquarters)
  WHERE is_headquarters = TRUE;

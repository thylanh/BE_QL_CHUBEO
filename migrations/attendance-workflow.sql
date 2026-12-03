-- Adds attendance workflow columns (overtime tracking, manager review/reason/approval)
-- for both attendance and employee_attendance tables.

DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY['attendance', 'employee_attendance']
  LOOP
    IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
      EXECUTE format(
        'ALTER TABLE %I
           ADD COLUMN IF NOT EXISTS overtime_minutes INTEGER NOT NULL DEFAULT 0,
           ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT ''PENDING'',
           ADD COLUMN IF NOT EXISTS adjustment_reason TEXT,
           ADD COLUMN IF NOT EXISTS approved_by TEXT,
           ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ',
        v_tbl
      );
    END IF;
  END LOOP;
END $$;

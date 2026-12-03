-- Adds per-branch isolation (branch_id), backfills existing data
-- to the headquarters/default branch, and creates branch-scoped indexes.

ALTER TABLE branches
  ADD COLUMN IF NOT EXISTS table_count INTEGER NOT NULL DEFAULT 0;

DO $$
DECLARE
  v_branch_type TEXT;
  v_default_branch TEXT;
  v_tbl TEXT;
BEGIN
  SELECT CASE WHEN data_type = 'uuid' THEN 'UUID' ELSE 'TEXT' END
    INTO v_branch_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'branches' AND column_name = 'id';

  v_branch_type := COALESCE(v_branch_type, 'TEXT');

  SELECT id::TEXT INTO v_default_branch
  FROM branches
  ORDER BY is_headquarters DESC,
           CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END,
           created_at ASC
  LIMIT 1;

  FOREACH v_tbl IN ARRAY ARRAY[
    'menu_items',
    'inventory',
    'inventory_transactions',
    'orders',
    'shop_cashbook_entries',
    'employees',
    'employee_attendance',
    'attendance',
    'employee_payrolls',
    'payroll',
    'calendar_events'
  ]
  LOOP
    IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
      EXECUTE format(
        'ALTER TABLE %I ADD COLUMN IF NOT EXISTS branch_id %s',
        v_tbl, v_branch_type
      );
    END IF;
  END LOOP;

  -- Backfill inventory_transactions from inventory first
  IF to_regclass('public.inventory_transactions') IS NOT NULL
     AND to_regclass('public.inventory') IS NOT NULL THEN
    EXECUTE format(
      'UPDATE inventory_transactions t
       SET branch_id = COALESCE(t.branch_id, i.branch_id::%s)
       FROM inventory i
       WHERE i.id::TEXT = t.inventory_item_id::TEXT
         AND t.branch_id IS NULL',
      v_branch_type
    );
  END IF;

  -- Backfill attendance & payroll from employees
  IF to_regclass('public.employee_attendance') IS NOT NULL
     AND to_regclass('public.employees') IS NOT NULL THEN
    EXECUTE format(
      'UPDATE employee_attendance a
       SET branch_id = COALESCE(a.branch_id, e.branch_id::%s)
       FROM employees e
       WHERE e.id::TEXT = a.employee_id::TEXT
         AND a.branch_id IS NULL',
      v_branch_type
    );
  END IF;

  IF to_regclass('public.attendance') IS NOT NULL
     AND to_regclass('public.employees') IS NOT NULL THEN
    EXECUTE format(
      'UPDATE attendance a
       SET branch_id = COALESCE(a.branch_id, e.branch_id::%s)
       FROM employees e
       WHERE e.id::TEXT = a.employee_id::TEXT
         AND a.branch_id IS NULL',
      v_branch_type
    );
  END IF;

  IF to_regclass('public.employee_payrolls') IS NOT NULL
     AND to_regclass('public.employees') IS NOT NULL THEN
    EXECUTE format(
      'UPDATE employee_payrolls p
       SET branch_id = COALESCE(p.branch_id, e.branch_id::%s)
       FROM employees e
       WHERE e.id::TEXT = p.employee_id::TEXT
         AND p.branch_id IS NULL',
      v_branch_type
    );
  END IF;

  IF to_regclass('public.payroll') IS NOT NULL
     AND to_regclass('public.employees') IS NOT NULL THEN
    EXECUTE format(
      'UPDATE payroll p
       SET branch_id = COALESCE(p.branch_id, e.branch_id::%s)
       FROM employees e
       WHERE e.id::TEXT = p.employee_id::TEXT
         AND p.branch_id IS NULL',
      v_branch_type
    );
  END IF;

  -- Backfill remaining NULL branch_id to default/headquarters branch
  IF v_default_branch IS NOT NULL THEN
    FOREACH v_tbl IN ARRAY ARRAY[
      'menu_items',
      'inventory',
      'inventory_transactions',
      'orders',
      'shop_cashbook_entries',
      'employees',
      'employee_attendance',
      'attendance',
      'employee_payrolls',
      'payroll',
      'calendar_events'
    ]
    LOOP
      IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
        EXECUTE format(
          'UPDATE %I
           SET branch_id = COALESCE(branch_id, $1::%s)
           WHERE branch_id IS NULL',
          v_tbl, v_branch_type
        ) USING v_default_branch;
      END IF;
    END LOOP;
  END IF;
END $$;

-- Indexes for fast branch-scoped queries
CREATE INDEX IF NOT EXISTS menu_items_branch_idx
  ON menu_items (branch_id, name);

CREATE INDEX IF NOT EXISTS inventory_branch_idx
  ON inventory (branch_id, name);

CREATE INDEX IF NOT EXISTS inventory_transactions_branch_idx
  ON inventory_transactions (branch_id, created_at DESC);

CREATE INDEX IF NOT EXISTS orders_branch_created_idx
  ON orders (branch_id, created_at DESC);

CREATE INDEX IF NOT EXISTS orders_branch_status_idx
  ON orders (branch_id, status, created_at DESC);

DO $$
BEGIN
  IF to_regclass('public.shop_cashbook_entries') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS shop_cashbook_entries_branch_occurred_at_idx
      ON shop_cashbook_entries (branch_id, occurred_at DESC);
  END IF;
  IF to_regclass('public.employees') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS employees_branch_idx
      ON employees (branch_id, full_name);
  END IF;
  IF to_regclass('public.calendar_events') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS calendar_events_branch_idx
      ON calendar_events (branch_id, start);
  END IF;
END $$;

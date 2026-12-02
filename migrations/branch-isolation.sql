-- Run after migrations/branch-management.sql.
-- Adds per-branch isolation columns (tenant_id, branch_id), backfills existing data
-- to the default/headquarters branch, and creates branch-scoped indexes.

ALTER TABLE branches
  ADD COLUMN IF NOT EXISTS table_count INTEGER NOT NULL DEFAULT 0;

DO $$
DECLARE
  v_tenant_type TEXT;
  v_branch_type TEXT;
  v_default_tenant TEXT;
  v_default_branch TEXT;
  v_tbl TEXT;
BEGIN
  SELECT CASE WHEN data_type = 'uuid' THEN 'UUID' ELSE 'TEXT' END
    INTO v_tenant_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'tenants' AND column_name = 'id';

  SELECT CASE WHEN data_type = 'uuid' THEN 'UUID' ELSE 'TEXT' END
    INTO v_branch_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'branches' AND column_name = 'id';

  v_tenant_type := COALESCE(v_tenant_type, 'TEXT');
  v_branch_type := COALESCE(v_branch_type, 'TEXT');

  SELECT id::TEXT INTO v_default_tenant
  FROM tenants
  ORDER BY CASE WHEN code = 'default' THEN 0 ELSE 1 END, id ASC
  LIMIT 1;

  IF v_default_tenant IS NOT NULL THEN
    SELECT id::TEXT INTO v_default_branch
    FROM branches
    WHERE tenant_id::TEXT = v_default_tenant
    ORDER BY is_headquarters DESC,
             CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END,
             created_at ASC
    LIMIT 1;
  END IF;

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
        'ALTER TABLE %I ADD COLUMN IF NOT EXISTS tenant_id %s, ADD COLUMN IF NOT EXISTS branch_id %s',
        v_tbl, v_tenant_type, v_branch_type
      );
    END IF;
  END LOOP;

  -- Backfill inventory_transactions from inventory first
  IF to_regclass('public.inventory_transactions') IS NOT NULL
     AND to_regclass('public.inventory') IS NOT NULL THEN
    EXECUTE format(
      'UPDATE inventory_transactions t
       SET tenant_id = COALESCE(t.tenant_id, i.tenant_id::%s),
           branch_id = COALESCE(t.branch_id, i.branch_id::%s)
       FROM inventory i
       WHERE i.id::TEXT = t.inventory_item_id::TEXT
         AND (t.tenant_id IS NULL OR t.branch_id IS NULL)',
      v_tenant_type, v_branch_type
    );
  END IF;

  -- Backfill attendance & payroll from employees
  IF to_regclass('public.employee_attendance') IS NOT NULL
     AND to_regclass('public.employees') IS NOT NULL THEN
    EXECUTE format(
      'UPDATE employee_attendance a
       SET tenant_id = COALESCE(a.tenant_id, e.tenant_id::%s),
           branch_id = COALESCE(a.branch_id, e.branch_id::%s)
       FROM employees e
       WHERE e.id::TEXT = a.employee_id::TEXT
         AND (a.tenant_id IS NULL OR a.branch_id IS NULL)',
      v_tenant_type, v_branch_type
    );
  END IF;

  IF to_regclass('public.attendance') IS NOT NULL
     AND to_regclass('public.employees') IS NOT NULL THEN
    EXECUTE format(
      'UPDATE attendance a
       SET tenant_id = COALESCE(a.tenant_id, e.tenant_id::%s),
           branch_id = COALESCE(a.branch_id, e.branch_id::%s)
       FROM employees e
       WHERE e.id::TEXT = a.employee_id::TEXT
         AND (a.tenant_id IS NULL OR a.branch_id IS NULL)',
      v_tenant_type, v_branch_type
    );
  END IF;

  IF to_regclass('public.employee_payrolls') IS NOT NULL
     AND to_regclass('public.employees') IS NOT NULL THEN
    EXECUTE format(
      'UPDATE employee_payrolls p
       SET tenant_id = COALESCE(p.tenant_id, e.tenant_id::%s),
           branch_id = COALESCE(p.branch_id, e.branch_id::%s)
       FROM employees e
       WHERE e.id::TEXT = p.employee_id::TEXT
         AND (p.tenant_id IS NULL OR p.branch_id IS NULL)',
      v_tenant_type, v_branch_type
    );
  END IF;

  IF to_regclass('public.payroll') IS NOT NULL
     AND to_regclass('public.employees') IS NOT NULL THEN
    EXECUTE format(
      'UPDATE payroll p
       SET tenant_id = COALESCE(p.tenant_id, e.tenant_id::%s),
           branch_id = COALESCE(p.branch_id, e.branch_id::%s)
       FROM employees e
       WHERE e.id::TEXT = p.employee_id::TEXT
         AND (p.tenant_id IS NULL OR p.branch_id IS NULL)',
      v_tenant_type, v_branch_type
    );
  END IF;

  -- Backfill remaining NULL tenant_id / branch_id to default/headquarters branch
  IF v_default_tenant IS NOT NULL AND v_default_branch IS NOT NULL THEN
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
           SET tenant_id = COALESCE(tenant_id, $1::%s),
               branch_id = COALESCE(branch_id, $2::%s)
           WHERE tenant_id IS NULL OR branch_id IS NULL',
          v_tbl, v_tenant_type, v_branch_type
        ) USING v_default_tenant, v_default_branch;
      END IF;
    END LOOP;
  END IF;
END $$;

-- Indexes for fast branch-scoped queries
CREATE INDEX IF NOT EXISTS menu_items_scope_idx
  ON menu_items (tenant_id, branch_id, name);

CREATE INDEX IF NOT EXISTS inventory_scope_idx
  ON inventory (tenant_id, branch_id, name);

CREATE INDEX IF NOT EXISTS inventory_transactions_scope_idx
  ON inventory_transactions (tenant_id, branch_id, created_at DESC);

CREATE INDEX IF NOT EXISTS orders_scope_created_idx
  ON orders (tenant_id, branch_id, created_at DESC);

CREATE INDEX IF NOT EXISTS orders_scope_status_idx
  ON orders (tenant_id, branch_id, status, created_at DESC);

DO $$
BEGIN
  IF to_regclass('public.shop_cashbook_entries') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS shop_cashbook_entries_scope_occurred_at_idx
      ON shop_cashbook_entries (tenant_id, branch_id, occurred_at DESC);
  END IF;
  IF to_regclass('public.employees') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS employees_scope_idx
      ON employees (tenant_id, branch_id, full_name);
  END IF;
  IF to_regclass('public.calendar_events') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS calendar_events_scope_idx
      ON calendar_events (tenant_id, branch_id, start);
  END IF;
END $$;

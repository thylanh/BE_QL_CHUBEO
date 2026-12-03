-- Safely removes the tenants table and all tenant_id columns/indexes/constraints
-- from an existing multi-tenant database, keeping branches and branch_id intact.

DROP INDEX IF EXISTS branches_tenant_code_unique;
DROP INDEX IF EXISTS branches_one_headquarters_per_tenant;
DROP INDEX IF EXISTS menu_items_scope_idx;
DROP INDEX IF EXISTS inventory_scope_idx;
DROP INDEX IF EXISTS inventory_transactions_scope_idx;
DROP INDEX IF EXISTS orders_scope_created_idx;
DROP INDEX IF EXISTS orders_scope_status_idx;
DROP INDEX IF EXISTS shop_cashbook_entries_scope_occurred_at_idx;
DROP INDEX IF EXISTS employees_scope_idx;
DROP INDEX IF EXISTS calendar_events_scope_idx;

DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'branches',
    'users',
    'sessions',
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
      EXECUTE format('ALTER TABLE %I DROP COLUMN IF EXISTS tenant_id CASCADE', v_tbl);
    END IF;
  END LOOP;
END $$;

DROP TABLE IF EXISTS tenants CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS branches_code_unique
  ON branches (LOWER(code));

CREATE UNIQUE INDEX IF NOT EXISTS branches_one_headquarters_unique
  ON branches (is_headquarters)
  WHERE is_headquarters = TRUE;

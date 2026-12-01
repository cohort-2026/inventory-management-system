-- Run each statement individually if your SQL editor shows only the last result.
-- 1: check the table, required columns and indexes
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'product_packs'
ORDER BY ordinal_position;

-- 2: constraints
SELECT con.conname, pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con
JOIN pg_class cls ON cls.oid = con.conrelid
JOIN pg_namespace ns ON ns.oid = cls.relnamespace
WHERE ns.nspname = 'public' AND cls.relname = 'product_packs'
ORDER BY con.conname;

-- 3: indexes
SELECT indexname, indexdef FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'product_packs'
ORDER BY indexname;

-- 4: confirm old data is untouched (compare with baseline from before migration)
SELECT
  (SELECT count(*) FROM public.products) AS product_count,
  (SELECT count(*) FROM public.inventory) AS inventory_rows,
  (SELECT count(*) FROM public.stock_movements) AS movement_rows,
  (SELECT count(*) FROM public.product_packs) AS pack_definitions;

-- 5: trigger
SELECT trigger_name, event_manipulation, action_statement
FROM information_schema.triggers
WHERE trigger_schema = 'public' AND event_object_table = 'product_packs';

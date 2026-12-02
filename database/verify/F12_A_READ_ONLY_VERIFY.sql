-- Run one SELECT at a time in Supabase SQL Editor to view every result.
-- 1. New tables and their current row counts (should be zero initially).
SELECT 'purchase_orders' AS table_name, COUNT(*) AS row_count FROM public.purchase_orders
UNION ALL SELECT 'purchase_order_lines', COUNT(*) FROM public.purchase_order_lines
UNION ALL SELECT 'purchase_order_outbox', COUNT(*) FROM public.purchase_order_outbox
UNION ALL SELECT 'purchase_order_events', COUNT(*) FROM public.purchase_order_events;

-- 2. Confirm GRN nullable link columns and new overreceipt metadata.
SELECT table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema='public' AND (
 (table_name='goods_receipts' AND column_name='purchase_order_id')
 OR (table_name='goods_receipt_lines' AND column_name IN
 ('purchase_order_line_id','po_overreceipt_confirmed','po_overreceipt_note')))
ORDER BY table_name, column_name;

-- 3. Existing standalone GRN counts must remain unchanged.
SELECT status, COUNT(*) AS receipt_count,
 COUNT(*) FILTER (WHERE purchase_order_id IS NOT NULL) AS po_linked
FROM public.goods_receipts GROUP BY status ORDER BY status;

-- 4. Constraints on newly added tables and GRN links.
SELECT cl.relname AS table_name, co.conname AS constraint_name,
 pg_get_constraintdef(co.oid) AS definition
FROM pg_constraint co
JOIN pg_class cl ON cl.oid=co.conrelid
JOIN pg_namespace ns ON ns.oid=cl.relnamespace
WHERE ns.nspname='public' AND
 (cl.relname LIKE 'purchase_order%' OR co.conname LIKE 'f12_%')
ORDER BY table_name, constraint_name;

-- 5. No inventory or ledger writes are performed by this migration.
-- Compare these counts with your pre-migration baseline when available.
SELECT (SELECT COUNT(*) FROM public.inventory) AS inventory_rows,
       (SELECT COUNT(*) FROM public.stock_movements) AS movement_rows;

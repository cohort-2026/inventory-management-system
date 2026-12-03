
-- F13: Preserve supplier sourcing details on purchase order lines.
-- Additive migration. Existing PO lines remain unchanged.

BEGIN;

ALTER TABLE public.purchase_order_lines
  ADD COLUMN IF NOT EXISTS supplier_sku_snapshot varchar(120),
  ADD COLUMN IF NOT EXISTS supplier_pack_qty_snapshot numeric(18,4),
  ADD COLUMN IF NOT EXISTS supplier_last_price_snapshot numeric(18,4),
  ADD COLUMN IF NOT EXISTS supplier_lead_time_days_snapshot integer;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'f13_po_line_supplier_pack_qty_check'
      AND conrelid = 'public.purchase_order_lines'::regclass
  ) THEN
    ALTER TABLE public.purchase_order_lines
      ADD CONSTRAINT f13_po_line_supplier_pack_qty_check
      CHECK (
        supplier_pack_qty_snapshot IS NULL
        OR supplier_pack_qty_snapshot > 0
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'f13_po_line_supplier_last_price_check'
      AND conrelid = 'public.purchase_order_lines'::regclass
  ) THEN
    ALTER TABLE public.purchase_order_lines
      ADD CONSTRAINT f13_po_line_supplier_last_price_check
      CHECK (
        supplier_last_price_snapshot IS NULL
        OR supplier_last_price_snapshot >= 0
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'f13_po_line_supplier_lead_time_check'
      AND conrelid = 'public.purchase_order_lines'::regclass
  ) THEN
    ALTER TABLE public.purchase_order_lines
      ADD CONSTRAINT f13_po_line_supplier_lead_time_check
      CHECK (
        supplier_lead_time_days_snapshot IS NULL
        OR supplier_lead_time_days_snapshot >= 0
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'f13_po_line_supplier_sku_nonempty_check'
      AND conrelid = 'public.purchase_order_lines'::regclass
  ) THEN
    ALTER TABLE public.purchase_order_lines
      ADD CONSTRAINT f13_po_line_supplier_sku_nonempty_check
      CHECK (
        supplier_sku_snapshot IS NULL
        OR length(btrim(supplier_sku_snapshot)) > 0
      );
  END IF;
END;
$$;

COMMIT;

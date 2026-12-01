-- F10-C3 additive receipt pack-audit columns. Run before deploying new receiving controller.
BEGIN;
ALTER TABLE public.goods_receipt_lines
  ADD COLUMN IF NOT EXISTS selected_pack_id uuid REFERENCES public.product_packs(pack_id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS pack_factor_snapshot numeric(18,0),
  ADD COLUMN IF NOT EXISTS pack_quantity_snapshot numeric(18,0),
  ADD COLUMN IF NOT EXISTS loose_quantity_snapshot numeric(18,0);

ALTER TABLE public.goods_receipt_lines
  ADD CONSTRAINT f10_receipt_pack_snapshot_consistency CHECK (
    (selected_pack_id IS NULL AND pack_factor_snapshot IS NULL
      AND pack_quantity_snapshot IS NULL AND loose_quantity_snapshot IS NULL)
    OR
    (pack_factor_snapshot IS NOT NULL AND pack_factor_snapshot >= 1
      AND pack_quantity_snapshot IS NOT NULL AND pack_quantity_snapshot >= 0
      AND loose_quantity_snapshot IS NOT NULL AND loose_quantity_snapshot >= 0
      AND received_packs = pack_quantity_snapshot * pack_factor_snapshot + loose_quantity_snapshot
      AND units_per_pack = 1)
  );
COMMIT;

-- F10-A: additive product-pack definitions. Does not change balances or historical records.
-- Run exactly once using the project's migration workflow (or Supabase SQL Editor).
BEGIN;

CREATE TABLE public.product_packs (
    pack_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id uuid NOT NULL
      REFERENCES public.products(product_id) ON DELETE RESTRICT,
    name varchar(120) NOT NULL,
    qty numeric NOT NULL,
    barcode varchar(120),
    active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT f10_pack_name_nonempty CHECK (length(btrim(name)) > 0),
    CONSTRAINT f10_pack_qty_whole_positive CHECK (qty > 0 AND qty = trunc(qty)),
    CONSTRAINT f10_pack_barcode_nonempty CHECK (
      barcode IS NULL OR length(btrim(barcode)) > 0
    )
);

-- Case-insensitive pack names unique within each product, including inactive packs.
-- This prevents accidentally reusing a retired label with a different quantity.
CREATE UNIQUE INDEX f10_product_packs_product_name_uq
  ON public.product_packs (product_id, lower(btrim(name)));

-- Optional barcode. Unique across products when supplied.
CREATE UNIQUE INDEX f10_product_packs_barcode_uq
  ON public.product_packs (barcode)
  WHERE barcode IS NOT NULL;

CREATE INDEX f10_product_packs_product_active_idx
  ON public.product_packs (product_id, active);

-- Immutable product and pack factor: to change case sizes, deactivate the old
-- definition and insert another pack with a different name. Existing ledger
-- rows remain expressed in the product's existing base unit.
CREATE FUNCTION public.f10_product_pack_before_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.product_id IS DISTINCT FROM OLD.product_id
     OR NEW.qty IS DISTINCT FROM OLD.qty THEN
    RAISE EXCEPTION 'Pack product and quantity are immutable; create a new pack definition.'
      USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER f10_product_pack_before_update_trigger
BEFORE UPDATE ON public.product_packs
FOR EACH ROW
EXECUTE FUNCTION public.f10_product_pack_before_update();

COMMENT ON TABLE public.product_packs IS
  'F10 pack definitions: qty is a positive whole number of the product existing base units. Stock ledger always stays in base units.';
COMMENT ON COLUMN public.product_packs.qty IS
  'Immutable conversion factor: base units per one pack.';

COMMIT;

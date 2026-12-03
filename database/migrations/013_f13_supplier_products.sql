
-- F13: Supplier-product catalogue and preferred sourcing
-- Additive migration. Does not modify existing supplier or product records.

BEGIN;

CREATE TABLE IF NOT EXISTS public.supplier_products (
  supplier_product_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  supplier_id uuid NOT NULL
    REFERENCES public.suppliers(supplier_id) ON DELETE RESTRICT,

  product_id uuid NOT NULL
    REFERENCES public.products(product_id) ON DELETE RESTRICT,

  supplier_sku varchar(120),
  pack_qty numeric(18,4) NOT NULL DEFAULT 1,
  last_price numeric(18,4),
  lead_time_days integer,
  preferred boolean NOT NULL DEFAULT false,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT f13_supplier_products_unique
    UNIQUE (supplier_id, product_id),

  CONSTRAINT f13_supplier_products_pack_qty
    CHECK (pack_qty > 0),

  CONSTRAINT f13_supplier_products_last_price
    CHECK (last_price IS NULL OR last_price >= 0),

  CONSTRAINT f13_supplier_products_lead_time
    CHECK (lead_time_days IS NULL OR lead_time_days >= 0),

  CONSTRAINT f13_supplier_products_sku_nonempty
    CHECK (supplier_sku IS NULL OR length(btrim(supplier_sku)) > 0)
);

-- A product can have only one preferred supplier.
CREATE UNIQUE INDEX IF NOT EXISTS
  f13_supplier_products_one_preferred_idx
ON public.supplier_products(product_id)
WHERE preferred = true;

CREATE INDEX IF NOT EXISTS
  f13_supplier_products_product_idx
ON public.supplier_products(product_id);

CREATE INDEX IF NOT EXISTS
  f13_supplier_products_supplier_idx
ON public.supplier_products(supplier_id);

-- Maintain updated_at.
CREATE OR REPLACE FUNCTION public.f13_supplier_products_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS f13_supplier_products_updated_at_trigger
ON public.supplier_products;

CREATE TRIGGER f13_supplier_products_updated_at_trigger
BEFORE UPDATE ON public.supplier_products
FOR EACH ROW
EXECUTE FUNCTION public.f13_supplier_products_updated_at();

-- Express backend owns authorization.
ALTER TABLE public.supplier_products ENABLE ROW LEVEL SECURITY;

COMMIT;

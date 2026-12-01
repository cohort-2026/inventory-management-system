-- F11: Add unique, optional product barcodes.

ALTER TABLE public.products
ADD COLUMN IF NOT EXISTS barcode varchar;

-- Prevent duplicate non-empty barcodes.
CREATE UNIQUE INDEX IF NOT EXISTS
    products_barcode_unique_idx
ON public.products (barcode)
WHERE barcode IS NOT NULL;
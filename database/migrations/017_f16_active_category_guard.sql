-- F16-C: prevent new product assignments to archived categories.
-- Existing products retain their historical category references.
BEGIN;
CREATE OR REPLACE FUNCTION public.f16_require_active_category()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  valid_category boolean;
BEGIN
  SELECT c.status = 'active'
  INTO valid_category
  FROM public.categories c
  WHERE c.category_id = NEW.category_id
  FOR SHARE;
  IF valid_category IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Category does not exist or is archived'
      USING ERRCODE = '23514', CONSTRAINT = 'f16_product_category_active';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER f16_product_category_active_guard
BEFORE INSERT OR UPDATE OF category_id ON public.products
FOR EACH ROW EXECUTE FUNCTION public.f16_require_active_category();
COMMIT;

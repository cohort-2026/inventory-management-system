-- Read only. Checks DB guard and safe references.
SELECT tgname, pg_get_triggerdef(oid) AS definition FROM pg_trigger
 WHERE tgrelid='public.products'::regclass AND tgname='f16_product_category_active_guard';
SELECT c.category_id, c.name, c.status, count(p.product_id) AS existing_products
 FROM public.categories c LEFT JOIN public.products p ON p.category_id=c.category_id
 GROUP BY c.category_id, c.name, c.status ORDER BY c.name;
SELECT l.code, l.type, l.status, coalesce(sum(i.quantity),0) AS stock_balance
 FROM public.locations l LEFT JOIN public.inventory i ON i.location_id=l.location_id
 GROUP BY l.location_id ORDER BY l.code;

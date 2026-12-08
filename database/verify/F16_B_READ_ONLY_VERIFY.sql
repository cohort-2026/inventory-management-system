-- One result set for Supabase SQL Editor: metadata and location classification.
SELECT jsonb_pretty(jsonb_build_object(
  'column', (SELECT jsonb_build_object('type',data_type,'nullable',is_nullable,'default',column_default)
             FROM information_schema.columns
             WHERE table_schema='public' AND table_name='locations' AND column_name='type'),
  'locations', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'code',code,'name',name,'type',type,'status',status) ORDER BY code),'[]'::jsonb)
                FROM public.locations),
  'constraints', (SELECT coalesce(jsonb_agg(jsonb_build_object('name',conname,'definition',pg_get_constraintdef(oid)) ORDER BY conname),'[]'::jsonb)
                  FROM pg_constraint WHERE conrelid='public.locations'::regclass
                  AND conname LIKE 'f16_%'),
  'transit_guard', (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.locations'::regclass
                    AND tgname='f16_system_transit_guard' AND tgenabled='O')
)) AS f16_b_verification;

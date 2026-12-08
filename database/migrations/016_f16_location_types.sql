-- F16-B: additive location types and protection for F9 transit location.
-- Apply to TEST database first. The migration is transactional.
BEGIN;

-- F9 expects an existing active SYS-TRANSIT location.
DO $$
BEGIN
  IF (SELECT COUNT(*) FROM public.locations WHERE code = 'SYS-TRANSIT') <> 1 THEN
    RAISE EXCEPTION 'F16 requires exactly one SYS-TRANSIT location';
  END IF;
  IF EXISTS (SELECT 1 FROM public.locations WHERE code = 'SYS-TRANSIT' AND status <> 'active') THEN
    RAISE EXCEPTION 'SYS-TRANSIT must be active before migrating';
  END IF;
END $$;

ALTER TABLE public.locations
  ADD COLUMN IF NOT EXISTS type varchar(16);

-- Refuse to silently overwrite an unexpected previous type implementation.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.locations WHERE type IS NOT NULL
             AND type NOT IN ('warehouse','shop','virtual')) THEN
    RAISE EXCEPTION 'Existing locations.type contains unsupported values';
  END IF;
  IF EXISTS (SELECT 1 FROM public.locations WHERE code = 'SYS-TRANSIT'
             AND type IS NOT NULL AND type <> 'virtual') THEN
    RAISE EXCEPTION 'SYS-TRANSIT has a conflicting existing type';
  END IF;
END $$;

UPDATE public.locations SET type = 'warehouse'
 WHERE type IS NULL AND code <> 'SYS-TRANSIT';
UPDATE public.locations SET type = 'virtual'
 WHERE code = 'SYS-TRANSIT' AND type IS NULL;

ALTER TABLE public.locations ALTER COLUMN type SET DEFAULT 'warehouse';
ALTER TABLE public.locations ALTER COLUMN type SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conrelid='public.locations'::regclass
                   AND conname='f16_location_type_check') THEN
    ALTER TABLE public.locations ADD CONSTRAINT f16_location_type_check
      CHECK (type IN ('warehouse','shop','virtual'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conrelid='public.locations'::regclass
                   AND conname='f16_transit_type_status_check') THEN
    ALTER TABLE public.locations ADD CONSTRAINT f16_transit_type_status_check
      CHECK (code <> 'SYS-TRANSIT' OR (type='virtual' AND status='active'));
  END IF;
END $$;

-- Prevent changes to the identity and operational state of the existing
-- F9 transit row, including renaming its code and deleting it.
CREATE OR REPLACE FUNCTION public.f16_protect_system_transit()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.code = 'SYS-TRANSIT' THEN
      RAISE EXCEPTION 'SYS-TRANSIT is a protected F9 system location' USING ERRCODE='23514';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.code = 'SYS-TRANSIT' AND (
       NEW.code IS DISTINCT FROM OLD.code
    OR NEW.type IS DISTINCT FROM OLD.type
    OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.location_id IS DISTINCT FROM OLD.location_id
  ) THEN
    RAISE EXCEPTION 'SYS-TRANSIT code, type, status and ID are immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS f16_system_transit_guard ON public.locations;
CREATE TRIGGER f16_system_transit_guard
BEFORE UPDATE OR DELETE ON public.locations
FOR EACH ROW EXECUTE FUNCTION public.f16_protect_system_transit();

COMMIT;

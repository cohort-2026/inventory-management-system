
-- F14: Manager approval for high-value or high-quantity stock losses.
-- Additive migration. Existing movement history and inventory remain unchanged.

BEGIN;

-- One configurable set of approval thresholds.
CREATE TABLE IF NOT EXISTS public.movement_approval_settings (
  settings_id boolean PRIMARY KEY DEFAULT true CHECK (settings_id = true),
  value_threshold numeric(18,4) NOT NULL DEFAULT 500 CHECK (value_threshold >= 0),
  quantity_threshold numeric(18,4) NOT NULL DEFAULT 20 CHECK (quantity_threshold > 0),
  updated_by uuid REFERENCES public.users(user_id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.movement_approval_settings (
  settings_id,
  value_threshold,
  quantity_threshold
)
VALUES (true, 500, 20)
ON CONFLICT (settings_id) DO NOTHING;

-- Pending requests do not change inventory until a Manager approves them.
CREATE TABLE IF NOT EXISTS public.movement_requests (
  request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  product_id uuid NOT NULL
    REFERENCES public.products(product_id) ON DELETE RESTRICT,

  location_id uuid NOT NULL
    REFERENCES public.locations(location_id) ON DELETE RESTRICT,

  requested_by uuid NOT NULL
    REFERENCES public.users(user_id) ON DELETE RESTRICT,

  movement_type varchar(20) NOT NULL
    CHECK (movement_type IN ('WRITE_OFF', 'ADJUSTMENT')),

  quantity numeric(18,4) NOT NULL CHECK (quantity > 0),

  direction varchar(10)
    CHECK (direction IS NULL OR direction IN ('increase', 'decrease')),

  reason_code_id uuid NOT NULL
    REFERENCES public.reason_codes(reason_code_id) ON DELETE RESTRICT,

  reference_no text,
  notes text,

  estimated_unit_cost numeric(18,4)
    CHECK (estimated_unit_cost IS NULL OR estimated_unit_cost >= 0),

  estimated_value numeric(18,4)
    CHECK (estimated_value IS NULL OR estimated_value >= 0),

  status varchar(12) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),

  reviewed_by uuid
    REFERENCES public.users(user_id) ON DELETE RESTRICT,

  review_comment text,

  reviewed_at timestamptz,

  posted_movement_id uuid
    REFERENCES public.stock_movements(movement_id) ON DELETE RESTRICT,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT movement_requests_adjustment_direction CHECK (
    (movement_type = 'WRITE_OFF' AND direction IS NULL)
    OR
    (movement_type = 'ADJUSTMENT' AND direction = 'decrease')
  ),

  CONSTRAINT movement_requests_review_consistency CHECK (
    (status = 'PENDING' AND reviewed_by IS NULL AND reviewed_at IS NULL
      AND review_comment IS NULL AND posted_movement_id IS NULL)
    OR
    (status = 'APPROVED' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL
      AND length(btrim(coalesce(review_comment, ''))) > 0
      AND posted_movement_id IS NOT NULL)
    OR
    (status = 'REJECTED' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL
      AND length(btrim(coalesce(review_comment, ''))) > 0
      AND posted_movement_id IS NULL)
    OR
    (status = 'CANCELLED' AND reviewed_by IS NULL AND reviewed_at IS NULL
      AND posted_movement_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_movement_requests_status_created
  ON public.movement_requests(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_movement_requests_requester_created
  ON public.movement_requests(requested_by, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_movement_requests_product
  ON public.movement_requests(product_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_movement_requests_posted_movement
  ON public.movement_requests(posted_movement_id)
  WHERE posted_movement_id IS NOT NULL;

ALTER TABLE public.movement_approval_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.movement_requests ENABLE ROW LEVEL SECURITY;

COMMIT;

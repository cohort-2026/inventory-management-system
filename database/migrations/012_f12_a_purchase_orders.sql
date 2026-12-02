-- F12-A additive foundation. Run in Supabase SQL Editor or migrations runner.
-- Does not change stock, existing GRNs, or current API behaviour.
BEGIN;

CREATE SEQUENCE IF NOT EXISTS public.f12_purchase_order_no_seq AS bigint START WITH 1 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS public.purchase_orders (
  purchase_order_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  po_no text NOT NULL UNIQUE DEFAULT ('PO-' || lpad(nextval('public.f12_purchase_order_no_seq')::text, 6, '0')),
  supplier_id uuid NOT NULL REFERENCES public.suppliers(supplier_id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES public.locations(location_id) ON DELETE RESTRICT,
  status varchar(16) NOT NULL DEFAULT 'DRAFT',
  currency_code varchar(3) NOT NULL DEFAULT 'ZAR',
  note text,
  created_by uuid NOT NULL REFERENCES public.users(user_id) ON DELETE RESTRICT,
  sent_by uuid REFERENCES public.users(user_id) ON DELETE RESTRICT,
  sent_at timestamptz,
  supplier_email_snapshot varchar(320),
  closed_by uuid REFERENCES public.users(user_id) ON DELETE RESTRICT,
  closed_at timestamptz,
  close_short_reason text,
  cancelled_by uuid REFERENCES public.users(user_id) ON DELETE RESTRICT,
  cancelled_at timestamptz,
  cancel_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT f12_po_status CHECK (status IN ('DRAFT','SENT','PARTIAL','RECEIVED','CLOSED','CANCELLED')),
  CONSTRAINT f12_po_currency_zar CHECK (currency_code = 'ZAR'),
  CONSTRAINT f12_po_sent_pair CHECK ((sent_at IS NULL) = (sent_by IS NULL)),
  CONSTRAINT f12_po_closed_pair CHECK ((closed_at IS NULL) = (closed_by IS NULL)),
  CONSTRAINT f12_po_cancelled_pair CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL)),
  CONSTRAINT f12_po_closed_reason CHECK (
    status <> 'CLOSED' OR
    (closed_at IS NOT NULL AND length(btrim(coalesce(close_short_reason,''))) > 0)
  ),
  CONSTRAINT f12_po_cancel_reason CHECK (
    status <> 'CANCELLED' OR
    (cancelled_at IS NOT NULL AND length(btrim(coalesce(cancel_reason,''))) > 0)
  ),
  CONSTRAINT f12_po_sent_state CHECK (
    status NOT IN ('SENT','PARTIAL','RECEIVED','CLOSED') OR sent_at IS NOT NULL
  )
);

CREATE TABLE IF NOT EXISTS public.purchase_order_lines (
  purchase_order_line_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id uuid NOT NULL REFERENCES public.purchase_orders(purchase_order_id) ON DELETE CASCADE,
  line_number integer NOT NULL,
  product_id uuid NOT NULL REFERENCES public.products(product_id) ON DELETE RESTRICT,
  ordered_base_quantity numeric(18,0) NOT NULL,
  selected_pack_id uuid REFERENCES public.product_packs(pack_id) ON DELETE RESTRICT,
  pack_name_snapshot varchar(160),
  pack_factor_snapshot numeric(18,0),
  pack_quantity_snapshot numeric(18,0),
  loose_quantity_snapshot numeric(18,0),
  base_unit_snapshot varchar(50) NOT NULL,
  unit_price_zar numeric(18,4),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT f12_po_line_number CHECK (line_number > 0),
  CONSTRAINT f12_po_line_quantity CHECK (ordered_base_quantity > 0),
  CONSTRAINT f12_po_line_price CHECK (unit_price_zar IS NULL OR unit_price_zar >= 0),
  CONSTRAINT f12_po_line_unit CHECK (length(btrim(base_unit_snapshot)) > 0),
  CONSTRAINT f12_po_line_pack_consistency CHECK (
    (selected_pack_id IS NULL AND pack_name_snapshot IS NULL AND pack_factor_snapshot IS NULL
       AND pack_quantity_snapshot IS NULL AND loose_quantity_snapshot IS NULL)
    OR
    (selected_pack_id IS NOT NULL AND length(btrim(coalesce(pack_name_snapshot,''))) > 0
       AND pack_factor_snapshot > 0 AND pack_quantity_snapshot >= 0 AND loose_quantity_snapshot >= 0
       AND ordered_base_quantity = pack_factor_snapshot * pack_quantity_snapshot + loose_quantity_snapshot)
  ),
  CONSTRAINT f12_po_line_number_unique UNIQUE (purchase_order_id, line_number),
  CONSTRAINT f12_po_line_product_unique UNIQUE (purchase_order_id, product_id)
);

-- Outbox is a durable intent record. PENDING_MANUAL is NOT proof of delivery.
CREATE TABLE IF NOT EXISTS public.purchase_order_outbox (
  outbox_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id uuid NOT NULL REFERENCES public.purchase_orders(purchase_order_id) ON DELETE RESTRICT,
  recipient_email varchar(320),
  subject text NOT NULL,
  body_text text NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'PENDING_MANUAL',
  attempt_count integer NOT NULL DEFAULT 0,
  last_error text,
  last_attempt_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT f12_outbox_status CHECK (status IN ('PENDING_MANUAL','QUEUED','SENDING','DELIVERED','FAILED')),
  CONSTRAINT f12_outbox_attempts CHECK (attempt_count >= 0),
  CONSTRAINT f12_outbox_delivery_consistency CHECK (status <> 'DELIVERED' OR delivered_at IS NOT NULL),
  CONSTRAINT f12_outbox_po_unique UNIQUE (purchase_order_id)
);

CREATE TABLE IF NOT EXISTS public.purchase_order_events (
  event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id uuid NOT NULL REFERENCES public.purchase_orders(purchase_order_id) ON DELETE RESTRICT,
  event_type varchar(40) NOT NULL,
  actor_id uuid REFERENCES public.users(user_id) ON DELETE RESTRICT,
  goods_receipt_id uuid REFERENCES public.goods_receipts(receipt_id) ON DELETE RESTRICT,
  from_status varchar(16),
  to_status varchar(16),
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT f12_event_type_nonempty CHECK (length(btrim(event_type)) > 0)
);

-- Nullable links keep all existing GRNs valid and stand-alone GRNs operational.
ALTER TABLE public.goods_receipts
  ADD COLUMN IF NOT EXISTS purchase_order_id uuid;
ALTER TABLE public.goods_receipt_lines
  ADD COLUMN IF NOT EXISTS purchase_order_line_id uuid;
ALTER TABLE public.goods_receipt_lines
  ADD COLUMN IF NOT EXISTS po_overreceipt_confirmed boolean NOT NULL DEFAULT false;
ALTER TABLE public.goods_receipt_lines
  ADD COLUMN IF NOT EXISTS po_overreceipt_note text;

ALTER TABLE public.goods_receipts
  ADD CONSTRAINT f12_grn_purchase_order_fkey
  FOREIGN KEY (purchase_order_id)
  REFERENCES public.purchase_orders(purchase_order_id) ON DELETE RESTRICT;
ALTER TABLE public.goods_receipt_lines
  ADD CONSTRAINT f12_grn_line_po_line_fkey
  FOREIGN KEY (purchase_order_line_id)
  REFERENCES public.purchase_order_lines(purchase_order_line_id) ON DELETE RESTRICT;
ALTER TABLE public.goods_receipt_lines
  ADD CONSTRAINT f12_grn_line_overreceipt_note_check
  CHECK (NOT po_overreceipt_confirmed OR length(btrim(coalesce(po_overreceipt_note,''))) > 0);

CREATE INDEX IF NOT EXISTS f12_po_supplier_status_idx ON public.purchase_orders(supplier_id, status);
CREATE INDEX IF NOT EXISTS f12_po_location_status_idx ON public.purchase_orders(location_id, status);
CREATE INDEX IF NOT EXISTS f12_po_status_created_idx ON public.purchase_orders(status, created_at DESC);
CREATE INDEX IF NOT EXISTS f12_po_lines_product_idx ON public.purchase_order_lines(product_id);
CREATE INDEX IF NOT EXISTS f12_grn_po_idx ON public.goods_receipts(purchase_order_id) WHERE purchase_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS f12_grn_line_po_idx ON public.goods_receipt_lines(purchase_order_line_id) WHERE purchase_order_line_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS f12_po_events_time_idx ON public.purchase_order_events(purchase_order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS f12_po_outbox_status_idx ON public.purchase_order_outbox(status, created_at);

COMMIT;

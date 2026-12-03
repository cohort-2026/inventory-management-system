
const API = `${(import.meta.env.VITE_API_URL ?? 'http://localhost:5000').replace(/\/$/, '')}/api`;

export type POStatus =
  | 'DRAFT'
  | 'SENT'
  | 'PARTIAL'
  | 'RECEIVED'
  | 'CLOSED'
  | 'CANCELLED';

export interface PurchaseOrder {
  purchase_order_id: string;
  po_no: string;
  status: POStatus;
  supplier_id: string;
  supplier_name: string;
  location_id: string;
  location_name: string;
  note: string | null;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
  closed_at?: string | null;
  email_status?: string | null;
  email_recipient?: string | null;
}

export interface POLine {
  purchase_order_line_id: string;
  product_id: string;
  product_name: string;
  sku: string;
  line_number: number;

  ordered_base_quantity: string;
  received_base_quantity: string;
  outstanding_base_quantity: string;

  selected_pack_id: string | null;
  pack_name_snapshot: string | null;
  pack_factor_snapshot: string | null;
  pack_quantity_snapshot: string | null;
  loose_quantity_snapshot: string | null;
  base_unit_snapshot: string;

  // Actual price saved on this purchase order.
  unit_price_zar: string | null;
  line_total_zar: string | null;

  // Supplier catalogue details captured when the PO lines are saved.
  supplier_sku_snapshot: string | null;
  supplier_pack_qty_snapshot: string | null;
  supplier_last_price_snapshot: string | null;
  supplier_lead_time_days_snapshot: number | null;
}

export type PODetail = {
  purchase_order: PurchaseOrder;
  lines: POLine[];
};

export type POListItem = Pick<
  PurchaseOrder,
  | 'purchase_order_id'
  | 'po_no'
  | 'status'
  | 'supplier_name'
  | 'location_name'
  | 'created_at'
  | 'supplier_id'
  | 'location_id'
>;

export type ReceiptSummary = {
  receipt_id: string;
  receipt_no: string;
  delivery_note: string;
  status: 'draft' | 'posted';
  created_at: string;
  posted_at: string | null;
};

export type POQuantity = {
  pack_id: string | null;
  pack_quantity: string;
  loose_quantity: string;
};

export type POLineInput = {
  product_id: string;
  quantity: POQuantity;
  unit_price_zar: string | null;
};

async function request<T>(
  path: string,
  method = 'GET',
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method,
    credentials: 'include',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  const result: unknown = await response.json().catch(() => ({}));

  if (!response.ok) {
    const value =
      result &&
      typeof result === 'object' &&
      'error' in result &&
      typeof result.error === 'string'
        ? result.error
        : `Request failed (${response.status})`;

    throw new Error(value);
  }

  return result as T;
}

const enc = encodeURIComponent;

export const listPOs = (status = '', page = 1) =>
  request<{
    items: POListItem[];
    total: number;
    page: number;
    pageSize: number;
  }>(
    `/purchase-orders?page=${page}${
      status ? `&status=${enc(status)}` : ''
    }`,
  );

export const getPO = (id: string) =>
  request<PODetail>(`/purchase-orders/${enc(id)}`);

export const createPO = (
  supplier_id: string,
  location_id: string,
  note: string,
) =>
  request<PODetail>('/purchase-orders', 'POST', {
    supplier_id,
    location_id,
    note,
  });

export const savePOLines = (
  id: string,
  lines: POLineInput[],
) =>
  request<PODetail>(
    `/purchase-orders/${enc(id)}/lines`,
    'PUT',
    { lines },
  );

export const sendPO = (id: string) =>
  request<PODetail>(
    `/purchase-orders/${enc(id)}/send`,
    'POST',
    {},
  );

export const closePO = (id: string, reason: string) =>
  request<PODetail>(
    `/purchase-orders/${enc(id)}/close`,
    'POST',
    { reason },
  );

export const cancelPO = (id: string, reason: string) =>
  request<PODetail>(
    `/purchase-orders/${enc(id)}/cancel`,
    'POST',
    { reason },
  );

export const listPOReceipts = (id: string) =>
  request<{ items: ReceiptSummary[] }>(
    `/purchase-orders/${enc(id)}/receipts`,
  );

export const createPOReceipt = (
  id: string,
  delivery_note: string,
  notes: string,
) =>
  request<{ receipt: { receipt_id: string } }>(
    `/purchase-orders/${enc(id)}/receipts`,
    'POST',
    { delivery_note, notes },
  );

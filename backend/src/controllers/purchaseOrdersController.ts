
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import type { SessionAuthenticatedRequest } from '../middleware/requireSession';
import { dbPool } from '../db/pool';
import { withTransaction, TransactionConcurrencyError } from '../db/withTransaction';

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

class PoError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

function respondError(res: Response, error: unknown): void {
  if (error instanceof PoError || error instanceof TransactionConcurrencyError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }

  const pg = error as { code?: string };

  if (pg?.code === '23505') {
    res.status(409).json({ error: 'Duplicate purchase-order line or identifier.' });
    return;
  }

  if (pg?.code === '23503') {
    res.status(400).json({ error: 'A referenced record no longer exists.' });
    return;
  }

  if (pg?.code === '23514' || pg?.code === '22P02' || pg?.code === '22003') {
    res.status(400).json({ error: 'Invalid purchase-order values.' });
    return;
  }

  console.error('F13 purchase-order request failed:', error);
  res.status(500).json({ error: 'Unable to process purchase order.' });
}

function object(value: unknown, name = 'body'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PoError(400, `${name} must be an object.`);
  }

  return value as Record<string, unknown>;
}

function only(value: Record<string, unknown>, keys: readonly string[]): void {
  const unknownKeys = Object.keys(value).filter(k => !keys.includes(k));

  if (unknownKeys.length) {
    throw new PoError(400, `Unexpected fields: ${unknownKeys.join(', ')}.`);
  }
}

function uuid(value: unknown, name: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new PoError(400, `${name} must be a UUID.`);
  }

  return value;
}

function text(
  value: unknown,
  name: string,
  max: number,
  optional = false,
): string | null {
  if (optional && (value === undefined || value === null || value === '')) {
    return null;
  }

  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > max
  ) {
    throw new PoError(400, `${name} must contain 1-${max} characters.`);
  }

  return value.trim();
}

function whole(value: unknown, name: string): string {
  if (
    typeof value !== 'string' ||
    value.length > 32 ||
    !/^(?:0|[1-9]\d*)$/.test(value)
  ) {
    throw new PoError(400, `${name} must be a non-negative whole-number string.`);
  }

  return value;
}

function price(value: unknown): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  if (
    typeof value !== 'string' ||
    !/^(?:0|[1-9]\d{0,13})(?:\.\d{1,4})?$/.test(value)
  ) {
    throw new PoError(
      400,
      'unit_price_zar must be a non-negative ZAR value with up to four decimal places.',
    );
  }

  return value;
}

function actor(req: SessionAuthenticatedRequest): string {
  return uuid(req.authenticatedUser?.id, 'authenticated user');
}

function orderId(req: SessionAuthenticatedRequest): string {
  return uuid(req.params.id, 'purchase order ID');
}

async function lockedOrder(client: PoolClient, poId: string) {
  const result = await client.query<{
    purchase_order_id: string;
    status: string;
    supplier_id: string;
    location_id: string;
    po_no: string;
    sent_at: string | null;
  }>(
    `SELECT purchase_order_id, status, supplier_id, location_id, po_no, sent_at
     FROM public.purchase_orders
     WHERE purchase_order_id = $1
     FOR UPDATE`,
    [poId],
  );

  const po = result.rows[0];

  if (!po) {
    throw new PoError(404, 'Purchase order not found.');
  }

  return po;
}

async function event(
  client: PoolClient,
  poId: string,
  type: string,
  user: string,
  from: string | null,
  to: string,
  note: string | null = null,
) {
  await client.query(
    `INSERT INTO public.purchase_order_events
      (purchase_order_id, event_type, actor_id, from_status, to_status, note)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [poId, type, user, from, to, note],
  );
}

async function detail(
  client: Pick<PoolClient, 'query'>,
  poId: string,
) {
  const order = await client.query(
    `SELECT
       po.*,
       s.name AS supplier_name,
       s.supplier_code,
       l.name AS location_name,
       ob.status AS email_status,
       ob.recipient_email AS email_recipient,
       ob.outbox_id
     FROM public.purchase_orders po
     JOIN public.suppliers s ON s.supplier_id = po.supplier_id
     JOIN public.locations l ON l.location_id = po.location_id
     LEFT JOIN public.purchase_order_outbox ob
       ON ob.purchase_order_id = po.purchase_order_id
     WHERE po.purchase_order_id = $1`,
    [poId],
  );

  if (!order.rows[0]) {
    throw new PoError(404, 'Purchase order not found.');
  }

  const lines = await client.query(
    `SELECT
       pol.*,
       p.name AS product_name,
       p.sku,
       COALESCE(received.received_base, 0)::text AS received_base_quantity,
       GREATEST(
         pol.ordered_base_quantity - COALESCE(received.received_base, 0),
         0
       )::text AS outstanding_base_quantity,
       (pol.ordered_base_quantity * pol.unit_price_zar)::text AS line_total_zar
     FROM public.purchase_order_lines pol
     JOIN public.products p ON p.product_id = pol.product_id
     LEFT JOIN LATERAL (
       SELECT SUM(gl.received_packs * gl.units_per_pack) AS received_base
       FROM public.goods_receipt_lines gl
       JOIN public.goods_receipts gr ON gr.receipt_id = gl.receipt_id
       WHERE gl.purchase_order_line_id = pol.purchase_order_line_id
         AND gr.purchase_order_id = pol.purchase_order_id
         AND gr.status = 'posted'
     ) received ON true
     WHERE pol.purchase_order_id = $1
     ORDER BY pol.line_number`,
    [poId],
  );

  return {
    purchase_order: order.rows[0],
    lines: lines.rows,
  };
}

export async function listPurchaseOrders(
  req: SessionAuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const status = req.query.status;

    if (
      status !== undefined &&
      (
        typeof status !== 'string' ||
        !['DRAFT', 'SENT', 'PARTIAL', 'RECEIVED', 'CLOSED', 'CANCELLED'].includes(status)
      )
    ) {
      throw new PoError(400, 'Invalid status filter.');
    }

    const page = req.query.page === undefined ? 1 : Number(req.query.page);

    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) {
      throw new PoError(400, 'Invalid page.');
    }

    const location =
      req.query.location_id === undefined
        ? null
        : uuid(req.query.location_id, 'location_id');

    const result = await dbPool.query(
      `SELECT
         po.purchase_order_id,
         po.po_no,
         po.status,
         po.created_at,
         po.updated_at,
         po.sent_at,
         po.supplier_id,
         po.location_id,
         s.name AS supplier_name,
         l.name AS location_name,
         COUNT(*) OVER()::integer AS total
       FROM public.purchase_orders po
       JOIN public.suppliers s USING (supplier_id)
       JOIN public.locations l USING (location_id)
       WHERE ($1::varchar IS NULL OR po.status = $1)
         AND ($2::uuid IS NULL OR po.location_id = $2)
       ORDER BY po.created_at DESC, po.purchase_order_id DESC
       LIMIT 50 OFFSET $3`,
      [status ?? null, location, (page - 1) * 50],
    );

    res.json({
      items: result.rows,
      total: result.rows[0]?.total ?? 0,
      page,
      pageSize: 50,
    });
  } catch (error) {
    respondError(res, error);
  }
}

export async function getPurchaseOrder(
  req: SessionAuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    res.json(await detail(dbPool, orderId(req)));
  } catch (error) {
    respondError(res, error);
  }
}

export async function createPurchaseOrder(
  req: SessionAuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const body = object(req.body);
    only(body, ['supplier_id', 'location_id', 'note']);

    const supplier = uuid(body.supplier_id, 'supplier_id');
    const location = uuid(body.location_id, 'location_id');
    const note = text(body.note, 'note', 2000, true);
    const user = actor(req);

    const created = await withTransaction(async client => {
      const s = await client.query<{ status: string }>(
        'SELECT status FROM public.suppliers WHERE supplier_id = $1 FOR SHARE',
        [supplier],
      );

      const l = await client.query<{ status: string }>(
        'SELECT status FROM public.locations WHERE location_id = $1 FOR SHARE',
        [location],
      );

      if (!s.rows[0] || !l.rows[0]) {
        throw new PoError(404, 'Supplier or location not found.');
      }

      if (s.rows[0].status !== 'active' || l.rows[0].status !== 'active') {
        throw new PoError(409, 'Supplier and destination must be active.');
      }

      const inserted = await client.query<{ purchase_order_id: string }>(
        `INSERT INTO public.purchase_orders
          (supplier_id, location_id, note, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING purchase_order_id`,
        [supplier, location, note, user],
      );

      const poId = inserted.rows[0]!.purchase_order_id;

      await event(client, poId, 'CREATED', user, null, 'DRAFT');

      return detail(client, poId);
    });

    res.status(201).json(created);
  } catch (error) {
    respondError(res, error);
  }
}

type Prepared = {
  product_id: string;
  base: string;
  selected_pack_id: string | null;
  pack_name: string | null;
  factor: string | null;
  packs: string | null;
  loose: string | null;
  base_unit: string;
  unit_price_zar: string | null;
  supplier_sku_snapshot: string | null;
  supplier_pack_qty_snapshot: string | null;
  supplier_last_price_snapshot: string | null;
  supplier_lead_time_days_snapshot: number | null;
};

async function prepareLines(
  client: PoolClient,
  raw: unknown,
  supplierId: string,
): Promise<Prepared[]> {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 100) {
    throw new PoError(400, 'Provide 1 to 100 purchase order lines.');
  }

  const parsed = raw.map((value, index) => {
    const line = object(value, `lines[${index}]`);
    only(line, ['product_id', 'quantity', 'unit_price_zar']);

    const quantity = object(line.quantity, `lines[${index}].quantity`);
    only(quantity, ['pack_id', 'pack_quantity', 'loose_quantity']);

    const packId =
      quantity.pack_id === null
        ? null
        : uuid(quantity.pack_id, `lines[${index}].quantity.pack_id`);

    const packs = whole(
      quantity.pack_quantity,
      `lines[${index}].quantity.pack_quantity`,
    );

    const loose = whole(
      quantity.loose_quantity,
      `lines[${index}].quantity.loose_quantity`,
    );

    if (packId === null && loose !== '0') {
      throw new PoError(
        400,
        'Without a selected pack, enter quantity using pack_quantity (base units) and zero loose_quantity.',
      );
    }

    return {
      product_id: uuid(line.product_id, `lines[${index}].product_id`),
      packId,
      packs,
      loose,
      unit_price_zar: price(line.unit_price_zar),
    };
  });

  if (new Set(parsed.map(line => line.product_id)).size !== parsed.length) {
    throw new PoError(400, 'Each product may appear only once per PO.');
  }

  const output: Prepared[] = [];

  for (const line of parsed) {
    const p = await client.query<{
      unit_of_measure: string;
      status: string;
    }>(
      `SELECT unit_of_measure, status
       FROM public.products
       WHERE product_id = $1
       FOR SHARE`,
      [line.product_id],
    );

    if (!p.rows[0]) {
      throw new PoError(404, 'Product not found.');
    }

    if (p.rows[0].status !== 'active') {
      throw new PoError(409, 'Archived products cannot be ordered.');
    }

    let factor = '1';
    let packName: string | null = null;

    if (line.packId !== null) {
      const pack = await client.query<{
        product_id: string;
        qty: string;
        name: string;
        active: boolean;
      }>(
        `SELECT product_id, qty::text AS qty, name, active
         FROM public.product_packs
         WHERE pack_id = $1
         FOR SHARE`,
        [line.packId],
      );

      if (!pack.rows[0]) {
        throw new PoError(404, 'Selected pack not found.');
      }

      if (pack.rows[0].product_id !== line.product_id) {
        throw new PoError(400, 'Pack belongs to another product.');
      }

      if (!pack.rows[0].active) {
        throw new PoError(409, 'Selected pack is inactive.');
      }

      factor = whole(pack.rows[0].qty, 'stored pack factor');

      if (factor === '0' || factor.length > 18) {
        throw new PoError(409, 'Stored pack factor is invalid for a PO snapshot.');
      }

      packName = pack.rows[0].name;
    }

    const base = (
      BigInt(line.packs) * BigInt(factor) + BigInt(line.loose)
    ).toString();

    if (base === '0' || base.length > 14) {
      throw new PoError(
        400,
        'Ordered base quantity must be positive and fit existing GRN numeric(18,4) precision (14 integer digits).',
      );
    }

    const supplierMapping = await client.query<{
      supplier_sku: string | null;
      pack_qty: string;
      last_price: string | null;
      lead_time_days: number | null;
    }>(
      `SELECT
         supplier_sku,
         pack_qty::text AS pack_qty,
         last_price::text AS last_price,
         lead_time_days
       FROM public.supplier_products
       WHERE supplier_id = $1
         AND product_id = $2
       FOR SHARE`,
      [supplierId, line.product_id],
    );

    const mapping = supplierMapping.rows[0] ?? null;

    // An explicitly entered PO price overrides the catalogue last price.
    const unitPrice = line.unit_price_zar ?? mapping?.last_price ?? null;

    output.push({
      product_id: line.product_id,
      base,
      selected_pack_id: line.packId,
      pack_name: packName,
      factor: line.packId ? factor : null,
      packs: line.packId ? line.packs : null,
      loose: line.packId ? line.loose : null,
      base_unit: p.rows[0].unit_of_measure,
      unit_price_zar: unitPrice,
      supplier_sku_snapshot: mapping?.supplier_sku ?? null,
      supplier_pack_qty_snapshot: mapping?.pack_qty ?? null,
      supplier_last_price_snapshot: mapping?.last_price ?? null,
      supplier_lead_time_days_snapshot: mapping?.lead_time_days ?? null,
    });
  }

  return output;
}

export async function replacePurchaseOrderLines(
  req: SessionAuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const id = orderId(req);
    const user = actor(req);
    const body = object(req.body);

    only(body, ['lines']);

    const result = await withTransaction(async client => {
      const po = await lockedOrder(client, id);

      if (po.status !== 'DRAFT') {
        throw new PoError(409, 'Only DRAFT purchase order lines may be edited.');
      }

      const lines = await prepareLines(client, body.lines, po.supplier_id);

      await client.query(
        'DELETE FROM public.purchase_order_lines WHERE purchase_order_id = $1',
        [id],
      );

      for (const [index, line] of lines.entries()) {
        await client.query(
          `INSERT INTO public.purchase_order_lines
            (
              purchase_order_id,
              line_number,
              product_id,
              ordered_base_quantity,
              selected_pack_id,
              pack_name_snapshot,
              pack_factor_snapshot,
              pack_quantity_snapshot,
              loose_quantity_snapshot,
              base_unit_snapshot,
              unit_price_zar,
              supplier_sku_snapshot,
              supplier_pack_qty_snapshot,
              supplier_last_price_snapshot,
              supplier_lead_time_days_snapshot
            )
           VALUES
            (
              $1, $2, $3, $4::numeric, $5, $6, $7::numeric,
              $8::numeric, $9::numeric, $10, $11::numeric,
              $12, $13::numeric, $14::numeric, $15
            )`,
          [
            id,
            index + 1,
            line.product_id,
            line.base,
            line.selected_pack_id,
            line.pack_name,
            line.factor,
            line.packs,
            line.loose,
            line.base_unit,
            line.unit_price_zar,
            line.supplier_sku_snapshot,
            line.supplier_pack_qty_snapshot,
            line.supplier_last_price_snapshot,
            line.supplier_lead_time_days_snapshot,
          ],
        );
      }

      await client.query(
        'UPDATE public.purchase_orders SET updated_at = now() WHERE purchase_order_id = $1',
        [id],
      );

      await event(
        client,
        id,
        'LINES_REPLACED',
        user,
        'DRAFT',
        'DRAFT',
        `${lines.length} line(s)`,
      );

      return detail(client, id);
    });

    res.json(result);
  } catch (error) {
    respondError(res, error);
  }
}

export async function sendPurchaseOrder(
  req: SessionAuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const id = orderId(req);
    const user = actor(req);
    const body = object(req.body ?? {});

    only(body, []);

    const result = await withTransaction(async client => {
      const po = await lockedOrder(client, id);

      if (po.status !== 'DRAFT') {
        throw new PoError(409, 'Only a DRAFT purchase order may be sent.');
      }

      const lineRows = await client.query<{
        product_id: string;
        sku: string;
        supplier_sku_snapshot: string | null;
        supplier_pack_qty_snapshot: string | null;
        supplier_last_price_snapshot: string | null;
        supplier_lead_time_days_snapshot: number | null;
        name: string;
        ordered_base_quantity: string;
        unit_price_zar: string | null;
      }>(
        `SELECT
           pol.product_id,
           p.sku,
           pol.supplier_sku_snapshot,
           pol.supplier_pack_qty_snapshot::text AS supplier_pack_qty_snapshot,
           pol.supplier_last_price_snapshot::text AS supplier_last_price_snapshot,
           pol.supplier_lead_time_days_snapshot,
           p.name,
           pol.ordered_base_quantity::text,
           pol.unit_price_zar::text
         FROM public.purchase_order_lines pol
         JOIN public.products p USING (product_id)
         WHERE pol.purchase_order_id = $1
         ORDER BY pol.line_number`,
        [id],
      );

      if (!lineRows.rowCount) {
        throw new PoError(409, 'Add purchase order lines before sending.');
      }

      const supplier = await client.query<{
        name: string;
        email: string | null;
        status: string;
      }>(
        'SELECT name, email, status FROM public.suppliers WHERE supplier_id = $1 FOR SHARE',
        [po.supplier_id],
      );

      if (!supplier.rows[0] || supplier.rows[0].status !== 'active') {
        throw new PoError(409, 'Supplier must be active before sending.');
      }

      const location = await client.query<{
        status: string;
        name: string;
      }>(
        'SELECT status, name FROM public.locations WHERE location_id = $1 FOR SHARE',
        [po.location_id],
      );

      if (!location.rows[0] || location.rows[0].status !== 'active') {
        throw new PoError(409, 'Destination must be active before sending.');
      }

      const recipient = supplier.rows[0].email?.trim() || null;
      const subject = `Purchase order ${po.po_no}`;

      const lines = lineRows.rows.map(line => {
        const supplierSku = line.supplier_sku_snapshot || line.sku;

        const sourcingDetails = [
          line.supplier_pack_qty_snapshot === null
            ? null
            : `supplier pack quantity ${line.supplier_pack_qty_snapshot}`,
          line.supplier_last_price_snapshot === null
            ? null
            : `catalogue last price ZAR ${line.supplier_last_price_snapshot}/base unit`,
          line.supplier_lead_time_days_snapshot === null
            ? null
            : `lead time ${line.supplier_lead_time_days_snapshot} days`,
        ].filter(Boolean);

        return [
          `${supplierSku} - ${line.name}: ${line.ordered_base_quantity} base units`,
          line.unit_price_zar === null
            ? ''
            : ` @ ZAR ${line.unit_price_zar}/base unit`,
          sourcingDetails.length
            ? ` (${sourcingDetails.join(', ')})`
            : '',
        ].join('');
      });

      const bodyText = [
        `Purchase order: ${po.po_no}`,
        `Supplier: ${supplier.rows[0].name}`,
        `Deliver to: ${location.rows[0].name}`,
        '',
        ...lines,
        '',
        'This is a prepared purchase order. Email has not been sent automatically.',
      ].join('\n');

      await client.query(
        `UPDATE public.purchase_orders
         SET status = 'SENT',
             sent_by = $2,
             sent_at = now(),
             supplier_email_snapshot = $3,
             updated_at = now()
         WHERE purchase_order_id = $1`,
        [id, user, recipient],
      );

      await client.query(
        `INSERT INTO public.purchase_order_outbox
          (purchase_order_id, recipient_email, subject, body_text, status)
         VALUES ($1, $2, $3, $4, 'PENDING_MANUAL')`,
        [id, recipient, subject, bodyText],
      );

      await event(
        client,
        id,
        'SENT',
        user,
        'DRAFT',
        'SENT',
        'Issued in application; email delivery pending manual action.',
      );

      return detail(client, id);
    });

    res.json(result);
  } catch (error) {
    respondError(res, error);
  }
}

export async function closePurchaseOrder(
  req: SessionAuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const id = orderId(req);
    const user = actor(req);
    const body = object(req.body);

    only(body, ['reason']);

    const reason = text(body.reason, 'close-short reason', 2000)!;

    const result = await withTransaction(async client => {
      const po = await lockedOrder(client, id);

      if (!['SENT', 'PARTIAL'].includes(po.status)) {
        throw new PoError(409, 'Only SENT or PARTIAL purchase orders can be closed short.');
      }

      const open = await client.query<{ remaining: string }>(
        `SELECT
           COALESCE(
             SUM(
               GREATEST(
                 pol.ordered_base_quantity - COALESCE(rcv.received, 0),
                 0
               )
             ),
             0
           )::numeric(18,0)::text AS remaining
         FROM public.purchase_order_lines pol
         LEFT JOIN LATERAL (
           SELECT SUM(gl.received_packs * gl.units_per_pack) AS received
           FROM public.goods_receipt_lines gl
           JOIN public.goods_receipts gr ON gr.receipt_id = gl.receipt_id
           WHERE gl.purchase_order_line_id = pol.purchase_order_line_id
             AND gr.purchase_order_id = pol.purchase_order_id
             AND gr.status = 'posted'
         ) rcv ON true
         WHERE pol.purchase_order_id = $1`,
        [id],
      );

      if (BigInt(open.rows[0]?.remaining ?? '0') <= 0n) {
        throw new PoError(409, 'No outstanding quantity remains to close short.');
      }

      const drafts = await client.query(
        `SELECT 1
         FROM public.goods_receipts
         WHERE purchase_order_id = $1
           AND status = 'draft'
         LIMIT 1`,
        [id],
      );

      if (drafts.rowCount) {
        throw new PoError(
          409,
          'Resolve draft GRNs linked to this purchase order before closing.',
        );
      }

      await client.query(
        `UPDATE public.purchase_orders
         SET status = 'CLOSED',
             closed_by = $2,
             closed_at = now(),
             close_short_reason = $3,
             updated_at = now()
         WHERE purchase_order_id = $1`,
        [id, user, reason],
      );

      await event(client, id, 'CLOSED_SHORT', user, po.status, 'CLOSED', reason);

      return detail(client, id);
    });

    res.json(result);
  } catch (error) {
    respondError(res, error);
  }
}

export async function cancelPurchaseOrder(
  req: SessionAuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const id = orderId(req);
    const user = actor(req);
    const body = object(req.body);

    only(body, ['reason']);

    const reason = text(body.reason, 'cancel reason', 2000)!;

    const result = await withTransaction(async client => {
      const po = await lockedOrder(client, id);

      if (!['DRAFT', 'SENT'].includes(po.status)) {
        throw new PoError(409, 'Only DRAFT or unreceived SENT orders can be cancelled.');
      }

      const attached = await client.query(
        'SELECT 1 FROM public.goods_receipts WHERE purchase_order_id = $1 LIMIT 1',
        [id],
      );

      if (attached.rowCount) {
        throw new PoError(409, 'An order with linked GRNs cannot be cancelled.');
      }

      await client.query(
        `UPDATE public.purchase_orders
         SET status = 'CANCELLED',
             cancelled_by = $2,
             cancelled_at = now(),
             cancel_reason = $3,
             updated_at = now()
         WHERE purchase_order_id = $1`,
        [id, user, reason],
      );

      await event(client, id, 'CANCELLED', user, po.status, 'CANCELLED', reason);

      return detail(client, id);
    });

    res.json(result);
  } catch (error) {
    respondError(res, error);
  }
}

export async function listPurchaseOrderReceipts(
  req: SessionAuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    const id = orderId(req);

    const existing = await dbPool.query(
      'SELECT 1 FROM public.purchase_orders WHERE purchase_order_id = $1',
      [id],
    );

    if (!existing.rowCount) {
      throw new PoError(404, 'Purchase order not found.');
    }

    const receipts = await dbPool.query(
      `SELECT receipt_id, receipt_no, delivery_note, status, created_at, posted_at
       FROM public.goods_receipts
       WHERE purchase_order_id = $1
       ORDER BY created_at, receipt_id`,
      [id],
    );

    res.json({ items: receipts.rows });
  } catch (error) {
    respondError(res, error);
  }
}

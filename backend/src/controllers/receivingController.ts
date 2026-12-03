
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import type { SessionAuthenticatedRequest } from '../middleware/requireSession';
import { dbPool } from '../db/pool';
import { withTransaction, TransactionConcurrencyError } from '../db/withTransaction';
import { postMovement } from '../services/stockMovementService';
import { StockRuleError } from '../services/stockRules';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class ApiError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message);
  }
}

function fail(res: Response, e: unknown): void {
  if (e instanceof ApiError || e instanceof StockRuleError || e instanceof TransactionConcurrencyError) {
    res.status(e.statusCode).json({ error: e.message });
    return;
  }
  const pg = e as { code?: string; constraint?: string };
  if (pg?.code === '23505') {
    res.status(409).json({ error: 'A supplier code, delivery note, or receipt line already exists.' });
    return;
  }
  if (pg?.code === '23503') {
    res.status(400).json({ error: 'A referenced record does not exist.' });
    return;
  }
  if (pg?.code === '23514' || pg?.code === '22P02' || pg?.code === '22003') {
    res.status(400).json({ error: 'One or more values violate validation rules.' });
    return;
  }
  console.error('F06 receiving request failed:', e);
  res.status(500).json({ error: 'Unable to complete receiving request.' });
}

function obj(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new ApiError(400, 'JSON object required.');
  return x as Record<string, unknown>;
}

function fields(o: Record<string, unknown>, allowed: string[]) {
  const extra = Object.keys(o).filter(k => !allowed.includes(k));
  if (extra.length) throw new ApiError(400, `Unexpected fields: ${extra.join(', ')}.`);
}

function str(x: unknown, name: string, max: number, required = true): string | null {
  if (x == null && !required) return null;
  if (typeof x !== 'string' || (required && !x.trim()) || x.trim().length > max) throw new ApiError(400, `${name} must be a ${required ? 'non-empty ' : ''}string (max ${max} characters).`);
  return x.trim() || null;
}

function id(x: unknown, name: string): string {
  if (typeof x !== 'string' || !UUID.test(x)) throw new ApiError(400, `${name} must be a UUID.`);
  return x;
}

function qty(x: unknown, name: string, positive = false): string {
  const v = String(x);
  if ((typeof x !== 'string' && typeof x !== 'number') || !/^\d+(?:\.\d{1,4})?$/.test(v) || v.length > 24 || (positive && !/[1-9]/.test(v))) throw new ApiError(400, `${name} must be ${positive ? 'positive' : 'nonnegative'} with up to four decimals.`);
  return v;
}

// F10: whole-number quantities only on new GRN lines. Unit costs remain decimal.
function whole(raw: unknown, name: string): string {
  if (typeof raw !== 'string' || raw.length > 60 || !/^(?:0|[1-9][0-9]*)$/.test(raw)) {
    throw new ApiError(400, `${name} must be a non-negative whole-number string.`);
  }
  return raw;
}

function databaseWholeBigInt(value: string, name: string): bigint {
  const match = /^(\d+)(?:\.0+)?$/.exec(value);

  if (!match?.[1]) {
    throw new ApiError(
      409,
      `${name} must be a whole number. Received: ${value}`
    );
  }

  return BigInt(match[1]);
}

type ReceiptQuantity = {
  pack_id: string | null;
  pack_quantity: string;
  loose_quantity: string;
};

async function resolveReceiptQuantity(
  client: PoolClient,
  productId: string,
  quantity: ReceiptQuantity
): Promise<{ base: string; factor: string }> {
  const product = await client.query<{ status: string }>(
    'SELECT status FROM public.products WHERE product_id=$1 FOR SHARE',
    [productId]
  );
  if (!product.rows[0] || product.rows[0].status !== 'active') {
    throw new ApiError(400, 'All receipt products must be active.');
  }

  let factor = '1';
  if (quantity.pack_id !== null) {
    const result = await client.query<{
      product_id: string;
      qty: string;
      active: boolean;
    }>(
      'SELECT product_id, qty::text AS qty, active FROM public.product_packs WHERE pack_id=$1 FOR SHARE',
      [quantity.pack_id]
    );

    const pack = result.rows[0];
    if (!pack) throw new ApiError(404, 'Selected product pack does not exist.');
    if (pack.product_id !== productId) throw new ApiError(400, 'Pack does not belong to the selected product.');
    if (!pack.active) throw new ApiError(409, 'Selected product pack is inactive.');

    factor = whole(pack.qty, 'Stored pack factor');
    if (factor.length > 18) throw new ApiError(400, 'Pack factor exceeds the GRN snapshot precision.');
    if (factor === '0') throw new ApiError(409, 'Stored pack factor must be positive.');
  }

  const base = (
    BigInt(quantity.pack_quantity) * BigInt(factor) + BigInt(quantity.loose_quantity)
  ).toString();

  // The existing GRN numeric(18,4) columns cannot hold more than 14 integer digits.
  if (base.length > 14) {
    throw new ApiError(400, 'Converted quantity exceeds the GRN database precision.');
  }

  return { base, factor };
}

function who(req: SessionAuthenticatedRequest): string {
  const v = req.authenticatedUser?.id;
  if (!v) throw new ApiError(401, 'Authentication required.');
  return id(v, 'user_id');
}

function receiptId(req: SessionAuthenticatedRequest): string {
  return id(req.params.id, 'receipt ID');
}

// F12-C: immutable ordered quantity is measured in base units. Posted GRNs alone
// count as received; draft GRNs never reserve or change on-order quantities.
type PoRow = {
  purchase_order_id: string;
  po_no: string;
  status: string;
  supplier_id: string;
  location_id: string;
};

async function lockPo(client: PoolClient, poId: string): Promise<PoRow> {
  const r = await client.query<PoRow>(
    `SELECT purchase_order_id,po_no,status,supplier_id,location_id
     FROM public.purchase_orders WHERE purchase_order_id=$1 FOR UPDATE`,
    [poId]
  );

  if (!r.rows[0]) throw new ApiError(404, 'Purchase order not found.');
  return r.rows[0];
}

function receivingAllowed(po: PoRow): void {
  if (po.status !== 'SENT' && po.status !== 'PARTIAL') {
    throw new ApiError(409, 'Only SENT or PARTIAL purchase orders may receive goods.');
  }
}

async function orderedLines(client: PoolClient, poId: string) {
  const r = await client.query<{
    purchase_order_line_id: string;
    product_id: string;
    ordered_base_quantity: string;
    received_base_quantity: string;
    outstanding_base_quantity: string;
  }>(
    `SELECT pol.purchase_order_line_id,pol.product_id,
      pol.ordered_base_quantity::text AS ordered_base_quantity,
      COALESCE(rcv.received,0)::text AS received_base_quantity,
      GREATEST(pol.ordered_base_quantity-COALESCE(rcv.received,0),0)::text AS outstanding_base_quantity
    FROM public.purchase_order_lines pol
    LEFT JOIN LATERAL (
      SELECT SUM(gl.received_packs*gl.units_per_pack) AS received
      FROM public.goods_receipt_lines gl
      JOIN public.goods_receipts gr ON gr.receipt_id=gl.receipt_id
      WHERE gl.purchase_order_line_id=pol.purchase_order_line_id
        AND gr.purchase_order_id=pol.purchase_order_id AND gr.status='posted'
    ) rcv ON true
    WHERE pol.purchase_order_id=$1 ORDER BY pol.line_number`,
    [poId]
  );

  return r.rows;
}

async function setPoStatusAfterPost(
  client: PoolClient,
  po: PoRow,
  actorId: string,
  rid: string
) {
  const lines = await orderedLines(client, po.purchase_order_id);

  const allFilled =
    lines.length > 0 &&
    lines.every((line) => {
      const received = databaseWholeBigInt(
        line.received_base_quantity,
        'PO cumulative received quantity'
      );

      const ordered = databaseWholeBigInt(
        line.ordered_base_quantity,
        'PO ordered quantity'
      );

      return received >= ordered;
    });

  const next = allFilled ? 'RECEIVED' : 'PARTIAL';

  await client.query(
    `UPDATE public.purchase_orders
     SET status=$2, updated_at=now() WHERE purchase_order_id=$1`,
    [po.purchase_order_id, next]
  );

  await client.query(
    `INSERT INTO public.purchase_order_events
      (purchase_order_id,event_type,actor_id,goods_receipt_id,from_status,to_status,note)
     VALUES ($1,'GRN_POSTED',$2,$3,$4,$5,$6)`,
    [po.purchase_order_id, actorId, rid, po.status, next, `Posted GRN ${rid}`]
  );

  return next;
}

async function active(
  client: PoolClient,
  table: 'suppliers' | 'locations',
  key: string,
  value: string
) {
  const r = await client.query(
    `SELECT status FROM public.${table} WHERE ${key}=$1 FOR SHARE`,
    [value]
  );

  if (!r.rowCount) throw new ApiError(404, `${table} record not found.`);
  if (r.rows[0].status !== 'active') throw new ApiError(400, `${table} record is inactive.`);
}

async function detail(client: PoolClient, receiptIdValue: string) {
  const r = await client.query(
    `SELECT r.*,s.name AS supplier_name,l.name AS location_name,u.first_name,u.last_name
     FROM public.goods_receipts r
     JOIN public.suppliers s USING(supplier_id)
     JOIN public.locations l USING(location_id)
     JOIN public.users u ON u.user_id=r.created_by
     WHERE receipt_id=$1`,
    [receiptIdValue]
  );

  if (!r.rowCount) throw new ApiError(404, 'GRN not found.');

  const lines = await client.query(
    `SELECT gl.*,p.name AS product_name,p.sku,p.unit_of_measure,
      (gl.received_packs*gl.units_per_pack)::text AS base_units,
      sm.movement_id,sm.movement_no
     FROM public.goods_receipt_lines gl
     JOIN public.products p USING(product_id)
     LEFT JOIN public.stock_movements sm
       ON sm.reference_id=gl.receipt_id
       AND sm.product_id=gl.product_id
       AND sm.movement_type='RECEIPT'
     WHERE gl.receipt_id=$1
     ORDER BY gl.line_number`,
    [receiptIdValue]
  );

  return { receipt: r.rows[0], lines: lines.rows };
}

export async function listSuppliers(_req: SessionAuthenticatedRequest, res: Response) {
  try {
    const r = await dbPool.query(
      'SELECT * FROM public.suppliers ORDER BY name,supplier_id LIMIT 500'
    );
    res.json({ items: r.rows });
  } catch (e) {
    fail(res, e);
  }
}

export async function createSupplier(req: SessionAuthenticatedRequest, res: Response) {
  try {
    const o = obj(req.body);
    fields(o, ['supplier_code', 'name', 'contact_name', 'email', 'phone', 'address']);

    const code = str(o.supplier_code, 'supplier_code', 40)!;
    if (!/^[A-Za-z0-9_-]+$/.test(code)) {
      throw new ApiError(400, 'Supplier code may only contain letters, numbers, - and _.');
    }

    const name = str(o.name, 'name', 200)!;
    const values = [
      code,
      name,
      str(o.contact_name, 'contact_name', 160, false),
      str(o.email, 'email', 254, false),
      str(o.phone, 'phone', 60, false),
      str(o.address, 'address', 2000, false)
    ];

    const r = await dbPool.query(
      `INSERT INTO public.suppliers
        (supplier_code,name,contact_name,email,phone,address)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      values
    );

    res.status(201).json({ supplier: r.rows[0] });
  } catch (e) {
    fail(res, e);
  }
}

export async function patchSupplier(req: SessionAuthenticatedRequest, res: Response) {
  try {
    const supplierId = id(req.params.id, 'supplier ID');
    const o = obj(req.body);
    fields(o, ['name', 'contact_name', 'email', 'phone', 'address', 'status']);

    if (!Object.keys(o).length) throw new ApiError(400, 'No fields supplied.');

    const values: unknown[] = [];
    const sets: string[] = [];

    for (const key of Object.keys(o)) {
      let v: unknown;

      if (key === 'status') {
        if (o.status !== 'active' && o.status !== 'inactive') {
          throw new ApiError(400, 'Invalid status.');
        }
        v = o.status;
      } else {
        v = str(
          o[key],
          key,
          key === 'name' ? 200 : key === 'email' ? 254 : key === 'address' ? 2000 : 160,
          key === 'name'
        );
      }

      values.push(v);
      sets.push(`${key}=$${values.length}`);
    }

    values.push(supplierId);

    const r = await dbPool.query(
      `UPDATE public.suppliers
       SET ${sets.join(', ')},updated_at=now()
       WHERE supplier_id=$${values.length}
       RETURNING *`,
      values
    );

    if (!r.rowCount) throw new ApiError(404, 'Supplier not found.');
    res.json({ supplier: r.rows[0] });
  } catch (e) {
    fail(res, e);
  }
}

export async function listReceipts(req: SessionAuthenticatedRequest, res: Response) {
  try {
    const q = req.query.status;
    if (q !== undefined && q !== 'draft' && q !== 'posted') {
      throw new ApiError(400, 'Invalid status.');
    }

    const page = req.query.page === undefined ? 1 : Number(req.query.page);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) {
      throw new ApiError(400, 'Invalid page.');
    }

    const result = await dbPool.query(
      `SELECT r.receipt_id,r.receipt_no,r.status,r.delivery_note,r.created_at,r.posted_at,
        s.name AS supplier_name,l.name AS location_name,
        COUNT(*) OVER()::integer AS total
       FROM public.goods_receipts r
       JOIN public.suppliers s USING(supplier_id)
       JOIN public.locations l USING(location_id)
       WHERE ($1::varchar IS NULL OR r.status=$1)
       ORDER BY r.created_at DESC,r.receipt_id DESC
       LIMIT 50 OFFSET $2`,
      [q ?? null, (page - 1) * 50]
    );

    res.json({
      items: result.rows,
      total: result.rows[0]?.total ?? 0,
      page,
      pageSize: 50
    });
  } catch (e) {
    fail(res, e);
  }
}

export async function getReceipt(req: SessionAuthenticatedRequest, res: Response) {
  try {
    const result = await detail(dbPool as unknown as PoolClient, receiptId(req));
    res.json(result);
  } catch (e) {
    fail(res, e);
  }
}

export async function createReceipt(req: SessionAuthenticatedRequest, res: Response) {
  try {
    const o = obj(req.body);
    fields(o, ['supplier_id', 'location_id', 'delivery_note', 'notes', 'purchase_order_id']);

    const poId = o.purchase_order_id == null ? null : id(o.purchase_order_id, 'purchase_order_id');
    const supplier = o.supplier_id == null ? null : id(o.supplier_id, 'supplier_id');
    const location = o.location_id == null ? null : id(o.location_id, 'location_id');
    const note = str(o.delivery_note, 'delivery_note', 120)!;
    const notes = str(o.notes, 'notes', 2000, false);
    const user = who(req);

    if (!poId && (!supplier || !location)) {
      throw new ApiError(400, 'supplier_id and location_id are required for stand-alone GRNs.');
    }

    const result = await withTransaction(async c => {
      let finalSupplier = supplier;
      let finalLocation = location;

      if (poId) {
        const po = await lockPo(c, poId);
        receivingAllowed(po);

        if (supplier && supplier !== po.supplier_id) {
          throw new ApiError(400, 'Supplier differs from purchase order.');
        }
        if (location && location !== po.location_id) {
          throw new ApiError(400, 'Location differs from purchase order.');
        }

        finalSupplier = po.supplier_id;
        finalLocation = po.location_id;
      }

      await active(c, 'suppliers', 'supplier_id', finalSupplier!);
      await active(c, 'locations', 'location_id', finalLocation!);

      const r = await c.query(
        `INSERT INTO public.goods_receipts
          (receipt_no,supplier_id,location_id,delivery_note,notes,created_by,purchase_order_id)
         VALUES ('GRN-'||lpad(nextval('public.f06_receipt_no_seq')::text,6,'0'),$1,$2,$3,$4,$5,$6)
         RETURNING *`,
        [finalSupplier, finalLocation, note, notes, user, poId]
      );

      return r.rows[0];
    });

    res.status(201).json({ receipt: result });
  } catch (e) {
    fail(res, e);
  }
}

// Convenience route POST /api/purchase-orders/:id/receipts. Uses the same F06
// creation transaction and validation as POST /api/receipts.
export async function createReceiptForPurchaseOrder(
  req: SessionAuthenticatedRequest,
  res: Response
): Promise<void> {
  try {
    const poId = id(req.params.id, 'purchase_order ID');
    const input = obj(req.body);
    fields(input, ['delivery_note', 'notes']);
    req.body = { ...input, purchase_order_id: poId };
    await createReceipt(req, res);
  } catch (e) {
    fail(res, e);
  }
}

export async function replaceReceiptLines(
  req: SessionAuthenticatedRequest,
  res: Response
): Promise<void> {
  try {
    const rid = receiptId(req);
    const o = obj(req.body);
    fields(o, ['lines']);

    if (!Array.isArray(o.lines) || o.lines.length < 1 || o.lines.length > 100) {
      throw new ApiError(400, 'Provide 1 to 100 receipt lines.');
    }

    const lines = o.lines.map((raw, index) => {
      const l = obj(raw);

      // Reject all legacy client-defined conversion factors and calculated totals.
      fields(l, [
        'product_id',
        'purchase_order_line_id',
        'expected_base_quantity',
        'quantity',
        'unit_cost',
        'short_delivery_note',
        'po_overreceipt_confirmed',
        'po_overreceipt_note'
      ]);

      if (l.po_overreceipt_confirmed !== undefined && typeof l.po_overreceipt_confirmed !== 'boolean') {
        throw new ApiError(400, 'po_overreceipt_confirmed must be a boolean.');
      }

      const q = obj(l.quantity);
      fields(q, ['pack_id', 'pack_quantity', 'loose_quantity']);

      const packId = q.pack_id === null ? null : id(q.pack_id, `lines[${index}].pack_id`);
      const packQuantity = whole(q.pack_quantity, `lines[${index}].pack_quantity`);
      const looseQuantity = whole(q.loose_quantity, `lines[${index}].loose_quantity`);

      if (packId === null && looseQuantity !== '0') {
        throw new ApiError(400, 'Use base quantity when no pack is selected; loose quantity must be zero.');
      }

      return {
        product_id: id(l.product_id, `lines[${index}].product_id`),
        purchase_order_line_id: l.purchase_order_line_id == null
          ? null
          : id(l.purchase_order_line_id, `lines[${index}].purchase_order_line_id`),
        expected_base_quantity: l.expected_base_quantity === undefined
          ? null
          : whole(l.expected_base_quantity, `lines[${index}].expected_base_quantity`),
        quantity: {
          pack_id: packId,
          pack_quantity: packQuantity,
          loose_quantity: looseQuantity
        },
        unit_cost: l.unit_cost == null ? null : qty(l.unit_cost, 'unit_cost'),
        short_delivery_note: str(l.short_delivery_note, 'short_delivery_note', 2000, false),
        po_overreceipt_confirmed: l.po_overreceipt_confirmed === true,
        po_overreceipt_note: str(l.po_overreceipt_note, 'po_overreceipt_note', 2000, false),
        has_overreceipt_confirmation: l.po_overreceipt_confirmed !== undefined
      };
    });

    if (new Set(lines.map(l => l.product_id)).size !== lines.length) {
      throw new ApiError(400, 'Each product may occur only once per GRN.');
    }

    const result = await withTransaction(async client => {
      // Lock the PO before the GRN, matching posting and PO closure's lock order.
      const linked = await client.query<{ purchase_order_id: string | null }>(
        'SELECT purchase_order_id FROM public.goods_receipts WHERE receipt_id=$1',
        [rid]
      );

      if (!linked.rows[0]) throw new ApiError(404, 'GRN not found.');

      const po = linked.rows[0].purchase_order_id
        ? await lockPo(client, linked.rows[0].purchase_order_id)
        : null;

      if (po) receivingAllowed(po);

      const receipt = await client.query<{ status: string; purchase_order_id: string | null }>(
        'SELECT status,purchase_order_id FROM public.goods_receipts WHERE receipt_id=$1 FOR UPDATE',
        [rid]
      );

      if (!receipt.rows[0]) throw new ApiError(404, 'GRN not found.');
      if (receipt.rows[0].purchase_order_id !== (po?.purchase_order_id ?? null)) {
        throw new ApiError(409, 'GRN purchase-order link changed. Retry.');
      }
      if (receipt.rows[0].status !== 'draft') {
        throw new ApiError(409, 'Posted GRNs are read-only.');
      }

      const poLines = po ? await orderedLines(client, po.purchase_order_id) : [];
      const poById = new Map(poLines.map(l => [l.purchase_order_line_id, l]));
      const prepared = [];

      for (const line of lines) {
        const converted = await resolveReceiptQuantity(client, line.product_id, line.quantity);
        let expected = BigInt(line.expected_base_quantity ?? '0');
        let shortNote = line.short_delivery_note;

        if (po) {
          if (!line.purchase_order_line_id) {
            throw new ApiError(400, 'Every PO-linked GRN line requires purchase_order_line_id.');
          }

          const ordered = poById.get(line.purchase_order_line_id);
          if (!ordered || ordered.product_id !== line.product_id) {
            throw new ApiError(400, 'Receipt line does not match a line on this purchase order.');
          }

          expected = BigInt(ordered.outstanding_base_quantity);

          // Partial PO deliveries are expected; remaining units stay on order.
          if (BigInt(converted.base) < expected && !shortNote) {
            shortNote = 'Partial delivery against purchase order; remaining quantity outstanding.';
          }
        } else if (line.purchase_order_line_id || line.has_overreceipt_confirmation || line.po_overreceipt_note) {
          throw new ApiError(400, 'Purchase-order fields cannot be supplied on stand-alone GRNs.');
        }

        if (!po && line.expected_base_quantity === null) {
          throw new ApiError(400, 'expected_base_quantity is required for stand-alone GRNs.');
        }
        if (BigInt(converted.base) < expected && !shortNote) {
          throw new ApiError(400, 'Short-delivery explanation is required.');
        }
        if (line.po_overreceipt_confirmed && !line.po_overreceipt_note) {
          throw new ApiError(400, 'Overreceipt explanation is required when confirming an excess.');
        }
        if (!po && line.po_overreceipt_confirmed) {
          throw new ApiError(400, 'Overreceipt confirmation requires a purchase order.');
        }
        if (expected.toString().length > 14) {
          throw new ApiError(400, 'Expected quantity exceeds GRN precision.');
        }

        prepared.push({
          ...line,
          expected: expected.toString(),
          base: converted.base,
          factor: converted.factor,
          short_delivery_note: shortNote
        });
      }

      if (po && new Set(prepared.map(l => l.purchase_order_line_id)).size !== prepared.length) {
        throw new ApiError(400, 'A purchase-order line can appear only once per GRN.');
      }

      await client.query(
        'DELETE FROM public.goods_receipt_lines WHERE receipt_id=$1',
        [rid]
      );

      for (const [i, line] of prepared.entries()) {
        await client.query(
          `INSERT INTO public.goods_receipt_lines
            (receipt_id,line_number,product_id,expected_packs,received_packs,units_per_pack,
             unit_cost,short_delivery_note,selected_pack_id,pack_factor_snapshot,
             pack_quantity_snapshot,loose_quantity_snapshot,purchase_order_line_id,
             po_overreceipt_confirmed,po_overreceipt_note)
           VALUES($1,$2,$3,$4::numeric,$5::numeric,1,$6,$7,$8,$9::numeric,$10::numeric,$11::numeric,$12,$13,$14)`,
          [
            rid,
            i + 1,
            line.product_id,
            line.expected,
            line.base,
            line.unit_cost,
            line.short_delivery_note,
            line.quantity.pack_id,
            line.factor,
            line.quantity.pack_quantity,
            line.quantity.loose_quantity,
            line.purchase_order_line_id,
            line.po_overreceipt_confirmed,
            line.po_overreceipt_note
          ]
        );
      }

      return detail(client, rid);
    });

    res.json(result);
  } catch (e) {
    fail(res, e);
  }
}

export async function postReceipt(
  req: SessionAuthenticatedRequest,
  res: Response
): Promise<void> {
  try {
    const rid = receiptId(req);
    const user = who(req);

    const result = await withTransaction(async client => {
      // Serialize all receipts against a PO and close-short on the PO row.
      // Read the immutable nullable link, lock PO first, then lock GRN.
      const linkResult = await client.query<{ purchase_order_id: string | null }>(
        'SELECT purchase_order_id FROM public.goods_receipts WHERE receipt_id=$1',
        [rid]
      );

      if (!linkResult.rows[0]) throw new ApiError(404, 'GRN not found.');

      const po = linkResult.rows[0].purchase_order_id
        ? await lockPo(client, linkResult.rows[0].purchase_order_id)
        : null;

      if (po) receivingAllowed(po);

      const receiptResult = await client.query(
        'SELECT * FROM public.goods_receipts WHERE receipt_id = $1 FOR UPDATE',
        [rid]
      );

      const receipt = receiptResult.rows[0];

      if (!receipt) throw new ApiError(404, 'GRN not found.');
      if (receipt.purchase_order_id !== (po?.purchase_order_id ?? null)) {
        throw new ApiError(409, 'GRN link changed; retry posting.');
      }
      if (receipt.status !== 'draft') {
        throw new ApiError(409, 'GRN already posted.');
      }

      if (po && (po.supplier_id !== receipt.supplier_id || po.location_id !== receipt.location_id)) {
        throw new ApiError(409, 'GRN supplier or destination differs from purchase order.');
      }

      await active(client, 'suppliers', 'supplier_id', receipt.supplier_id);
      await active(client, 'locations', 'location_id', receipt.location_id);

      // PostgreSQL NUMERIC comparisons and multiplication are exact.
      // Do not convert quantities to JavaScript Number values.
      const linesResult = await client.query<{
        product_id: string;
        unit_cost: string | null;
        short_delivery_note: string | null;
        is_short: boolean;
        has_stock: boolean;
        base_units: string;
        is_whole: boolean;
        purchase_order_line_id: string | null;
        po_overreceipt_confirmed: boolean;
        po_overreceipt_note: string | null;
      }>(
        `SELECT
           product_id,
           unit_cost::text AS unit_cost,
           purchase_order_line_id,po_overreceipt_confirmed,po_overreceipt_note,
           short_delivery_note,
           received_packs < expected_packs AS is_short,
           received_packs * units_per_pack > 0 AS has_stock,
           (received_packs * units_per_pack) = trunc(received_packs * units_per_pack)
             AND (expected_packs * units_per_pack) = trunc(expected_packs * units_per_pack) AS is_whole,
           (received_packs * units_per_pack)::text AS base_units
         FROM public.goods_receipt_lines
         WHERE receipt_id = $1
         ORDER BY line_number`,
        [rid]
      );

      if (linesResult.rows.length === 0) {
        throw new ApiError(400, 'Add at least one line before posting.');
      }

      if (po) {
        const ordered = new Map(
          (await orderedLines(client, po.purchase_order_id))
            .map(l => [l.purchase_order_line_id, l])
        );

        const seen = new Set<string>();

        for (const line of linesResult.rows) {
          const lineId = line.purchase_order_line_id;
          const pol = lineId ? ordered.get(lineId) : null;

          if (!pol || pol.product_id !== line.product_id || seen.has(lineId!)) {
            throw new ApiError(409, 'GRN line is missing or mismatches its purchase-order line.');
          }

          seen.add(lineId!);

          if (!line.is_whole) {
            throw new ApiError(409, 'PO-linked GRN quantities must be whole numbers.');
          }

          const received = databaseWholeBigInt(
            line.base_units,
            'GRN received quantity'
          );

          const outstanding = databaseWholeBigInt(
            pol.outstanding_base_quantity,
            'PO outstanding quantity'
          );

          if (
            received > outstanding &&
            (!line.po_overreceipt_confirmed || !line.po_overreceipt_note?.trim())
          ) {
            throw new ApiError(
              409,
              `Overreceipt on product ${line.product_id}: ${received.toString()} received, ${outstanding.toString()} outstanding. Confirm the excess and provide a note before posting.`
            );
          }
        }
      } else if (linesResult.rows.some(l => l.purchase_order_line_id || l.po_overreceipt_confirmed)) {
        throw new ApiError(409, 'Stand-alone GRNs cannot post purchase-order line links.');
      }

      const reasonResult = await client.query<{ reason_code_id: string }>(
        `SELECT reason_code_id
         FROM public.reason_codes
         WHERE movement_type = 'RECEIPT'
           AND code = 'SUPPLIER_DELIVERY'
           AND active = true
         LIMIT 1`
      );

      const supplierDeliveryReason = reasonResult.rows[0];

      if (!supplierDeliveryReason) {
        throw new ApiError(
          409,
          'Active SUPPLIER_DELIVERY reason code is missing; configure it before posting.'
        );
      }

      const movements: Awaited<ReturnType<typeof postMovement>>[] = [];

      for (const line of linesResult.rows) {
        if (!line.is_whole) {
          throw new ApiError(
            409,
            'This legacy GRN contains fractional stock quantities. Update its draft with whole quantities before posting.'
          );
        }

        if (line.is_short && !line.short_delivery_note?.trim()) {
          throw new ApiError(400, 'Short-delivery explanation required.');
        }

        // Zero-received lines stay on the GRN but do not write ledger entries
        // or update the supplier's last recorded price.
        if (!line.has_stock) {
          continue;
        }

        const notes = [
          `GRN ${receipt.receipt_no}`,
          `delivery ${receipt.delivery_note}`,
          line.short_delivery_note ?? ''
        ]
          .filter(Boolean)
          .join('; ')
          .slice(0, 2000);

        movements.push(
          await postMovement(client, {
            product_id: line.product_id,
            location_id: receipt.location_id,
            user_id: user,
            movement_type: 'RECEIPT',
            quantity: line.base_units,
            reason_code_id: supplierDeliveryReason.reason_code_id,
            reference_no: receipt.receipt_no,
            reference_id: rid,
            notes
          })
        );

        // F13: update the existing supplier-product catalogue price from
        // the posted GRN. unit_cost is the price per base unit.
        // A null cost leaves the previously recorded price unchanged.
        if (line.unit_cost !== null) {
          await client.query(
            `UPDATE public.supplier_products
             SET last_price = $3::numeric,
                 updated_at = now()
             WHERE supplier_id = $1
               AND product_id = $2`,
            [receipt.supplier_id, line.product_id, line.unit_cost]
          );
        }
      }

      if (movements.length === 0) {
        throw new ApiError(
          400,
          'A GRN requires at least one positive received quantity.'
        );
      }

      await client.query(
        `UPDATE public.goods_receipts
         SET status = 'posted',
             posted_by = $2,
             posted_at = now(),
             updated_at = now()
         WHERE receipt_id = $1`,
        [rid, user]
      );

      const purchaseOrderStatus = po
        ? await setPoStatusAfterPost(client, po, user, rid)
        : null;

      return {
        receipt_id: rid,
        receipt_no: receipt.receipt_no,
        status: 'posted',
        purchase_order_id: po?.purchase_order_id ?? null,
        purchase_order_status: purchaseOrderStatus,
        movements
      };
    });

    res.json(result);
  } catch (error) {
    fail(res, error);
  }
}

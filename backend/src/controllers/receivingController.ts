import type { Response } from 'express';
import type { PoolClient } from 'pg';
import type { SessionAuthenticatedRequest } from '../middleware/requireSession';
import { dbPool } from '../db/pool';
import { withTransaction } from '../db/withTransaction';
import { postMovement } from '../services/stockMovementService';
import { StockRuleError } from '../services/stockRules';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class ApiError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message);
  }
}

function fail(res: Response, e: unknown): void {
  if (e instanceof ApiError || e instanceof StockRuleError) {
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
  const product = await client.query<{status: string}>(
    'SELECT status FROM public.products WHERE product_id=$1 FOR SHARE',
    [productId]
  );
  if (!product.rows[0] || product.rows[0].status !== 'active') {
    throw new ApiError(400, 'All receipt products must be active.');
  }
  let factor = '1';
  if (quantity.pack_id !== null) {
    const result = await client.query<{
      product_id: string; qty: string; active: boolean;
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

async function active(client: PoolClient, table: 'suppliers' | 'locations', key: string, value: string) {
  const r = await client.query(`SELECT status FROM public.${table} WHERE ${key}=$1 FOR SHARE`, [value]);
  if (!r.rowCount) throw new ApiError(404, `${table} record not found.`);
  if (r.rows[0].status !== 'active') throw new ApiError(400, `${table} record is inactive.`);
}

async function detail(client: PoolClient, receiptIdValue: string) {
  const r = await client.query(`SELECT r.*,s.name AS supplier_name,l.name AS location_name,u.first_name,u.last_name FROM public.goods_receipts r JOIN public.suppliers s USING(supplier_id) JOIN public.locations l USING(location_id) JOIN public.users u ON u.user_id=r.created_by WHERE receipt_id=$1`, [receiptIdValue]);
  if (!r.rowCount) throw new ApiError(404, 'GRN not found.');
  const lines = await client.query(`SELECT gl.*,p.name AS product_name,p.sku,p.unit_of_measure,(gl.received_packs*gl.units_per_pack)::text AS base_units,sm.movement_id,sm.movement_no FROM public.goods_receipt_lines gl JOIN public.products p USING(product_id) LEFT JOIN public.stock_movements sm ON sm.reference_id=gl.receipt_id AND sm.product_id=gl.product_id AND sm.movement_type='RECEIPT' WHERE gl.receipt_id=$1 ORDER BY gl.line_number`, [receiptIdValue]);
  return { receipt: r.rows[0], lines: lines.rows };
}

export async function listSuppliers(_req: SessionAuthenticatedRequest, res: Response) {
  try {
    const r = await dbPool.query('SELECT * FROM public.suppliers ORDER BY name,supplier_id LIMIT 500');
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
    if (!/^[A-Za-z0-9_-]+$/.test(code)) throw new ApiError(400, 'Supplier code may only contain letters, numbers, - and _.');
    const name = str(o.name, 'name', 200)!;
    const values = [code, name, str(o.contact_name, 'contact_name', 160, false), str(o.email, 'email', 254, false), str(o.phone, 'phone', 60, false), str(o.address, 'address', 2000, false)];
    const r = await dbPool.query('INSERT INTO public.suppliers(supplier_code,name,contact_name,email,phone,address) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', values);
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
        if (o.status !== 'active' && o.status !== 'inactive') throw new ApiError(400, 'Invalid status.');
        v = o.status;
      } else v = str(o[key], key, key === 'name' ? 200 : key === 'email' ? 254 : key === 'address' ? 2000 : 160, key === 'name');
      values.push(v);
      sets.push(`${key}=$${values.length}`);
    }
    values.push(supplierId);
    const r = await dbPool.query(`UPDATE public.suppliers SET ${sets.join(', ')},updated_at=now() WHERE supplier_id=$${values.length} RETURNING *`, values);
    if (!r.rowCount) throw new ApiError(404, 'Supplier not found.');
    res.json({ supplier: r.rows[0] });
  } catch (e) {
    fail(res, e);
  }
}

export async function listReceipts(req: SessionAuthenticatedRequest, res: Response) {
  try {
    const q = req.query.status;
    if (q !== undefined && q !== 'draft' && q !== 'posted') throw new ApiError(400, 'Invalid status.');
    const page = req.query.page === undefined ? 1 : Number(req.query.page);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw new ApiError(400, 'Invalid page.');
    const result = await dbPool.query(`SELECT r.receipt_id,r.receipt_no,r.status,r.delivery_note,r.created_at,r.posted_at,s.name AS supplier_name,l.name AS location_name,COUNT(*) OVER()::integer AS total FROM public.goods_receipts r JOIN public.suppliers s USING(supplier_id) JOIN public.locations l USING(location_id) WHERE ($1::varchar IS NULL OR r.status=$1) ORDER BY r.created_at DESC,r.receipt_id DESC LIMIT 50 OFFSET $2`, [q ?? null, (page - 1) * 50]);
    res.json({ items: result.rows, total: result.rows[0]?.total ?? 0, page, pageSize: 50 });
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
    fields(o, ['supplier_id', 'location_id', 'delivery_note', 'notes']);
    const supplier = id(o.supplier_id, 'supplier_id'), location = id(o.location_id, 'location_id'), note = str(o.delivery_note, 'delivery_note', 120)!, notes = str(o.notes, 'notes', 2000, false), user = who(req);
    const result = await withTransaction(async c => {
      await active(c, 'suppliers', 'supplier_id', supplier);
      await active(c, 'locations', 'location_id', location);
      const r = await c.query(`INSERT INTO public.goods_receipts(receipt_no,supplier_id,location_id,delivery_note,notes,created_by) VALUES ('GRN-'||lpad(nextval('public.f06_receipt_no_seq')::text,6,'0'),$1,$2,$3,$4,$5) RETURNING *`, [supplier, location, note, notes, user]);
      return r.rows[0];
    });
    res.status(201).json({ receipt: result });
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
      fields(l, ['product_id', 'expected_base_quantity', 'quantity', 'unit_cost', 'short_delivery_note']);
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
        expected_base_quantity: whole(l.expected_base_quantity, `lines[${index}].expected_base_quantity`),
        quantity: { pack_id: packId, pack_quantity: packQuantity, loose_quantity: looseQuantity },
        unit_cost: l.unit_cost == null ? null : qty(l.unit_cost, 'unit_cost'),
        short_delivery_note: str(l.short_delivery_note, 'short_delivery_note', 2000, false)
      };
    });
    if (new Set(lines.map(l => l.product_id)).size !== lines.length) {
      throw new ApiError(400, 'Each product may occur only once per GRN.');
    }
    const result = await withTransaction(async client => {
      const receipt = await client.query<{status: string}>(
        'SELECT status FROM public.goods_receipts WHERE receipt_id=$1 FOR UPDATE', [rid]
      );
      if (!receipt.rows[0]) throw new ApiError(404, 'GRN not found.');
      if (receipt.rows[0].status !== 'draft') throw new ApiError(409, 'Posted GRNs are read-only.');

      // Validate *all* lines before deleting old ones. Transaction rollback protects drafts.
      const prepared = [];
      for (const line of lines) {
        const converted = await resolveReceiptQuantity(client, line.product_id, line.quantity);
        const expected = BigInt(line.expected_base_quantity);
        if (BigInt(converted.base) < expected && !line.short_delivery_note) {
          throw new ApiError(400, 'Short-delivery explanation is required.');
        }
        prepared.push({ ...line, base: converted.base, factor: converted.factor });
      }
      await client.query('DELETE FROM public.goods_receipt_lines WHERE receipt_id=$1', [rid]);
      for (const [i, line] of prepared.entries()) {
        await client.query(
          `INSERT INTO public.goods_receipt_lines (
             receipt_id, line_number, product_id, expected_packs, received_packs,
             units_per_pack, unit_cost, short_delivery_note, selected_pack_id,
             pack_factor_snapshot, pack_quantity_snapshot, loose_quantity_snapshot
           ) VALUES ($1,$2,$3,$4::numeric,$5::numeric,1,$6,$7,$8,$9::numeric,$10::numeric,$11::numeric)`,
          [rid, i + 1, line.product_id, line.expected_base_quantity, line.base,
           line.unit_cost, line.short_delivery_note, line.quantity.pack_id,
           line.factor, line.quantity.pack_quantity, line.quantity.loose_quantity]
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
      const receiptResult = await client.query(
        `SELECT *
         FROM public.goods_receipts
         WHERE receipt_id = $1
         FOR UPDATE`,
        [rid]
      );

      const receipt = receiptResult.rows[0];
      if (!receipt) {
        throw new ApiError(404, 'GRN not found.');
      }
      if (receipt.status !== 'draft') {
        throw new ApiError(409, 'GRN already posted.');
      }

      await active(client, 'suppliers', 'supplier_id', receipt.supplier_id);
      await active(client, 'locations', 'location_id', receipt.location_id);

      // PostgreSQL NUMERIC comparisons and multiplication are exact.
      // Do not convert quantities to JavaScript Number values.
      const linesResult = await client.query<{
        product_id: string;
        short_delivery_note: string | null;
        is_short: boolean;
        has_stock: boolean;
        base_units: string;
        is_whole: boolean;
      }>(
        `SELECT
           product_id,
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

      const movements = [];

      for (const line of linesResult.rows) {
        if (!line.is_whole) {
          throw new ApiError(409, 'This legacy GRN contains fractional stock quantities. Update its draft with whole quantities before posting.');
        }
        if (line.is_short && !line.short_delivery_note?.trim()) {
          throw new ApiError(400, 'Short-delivery explanation required.');
        }

        // Zero-received lines stay on the GRN but do not write ledger entries.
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

      return {
        receipt_id: rid,
        receipt_no: receipt.receipt_no,
        status: 'posted',
        movements
      };
    });

    res.json(result);
  } catch (error) {
    fail(res, error);
  }
}

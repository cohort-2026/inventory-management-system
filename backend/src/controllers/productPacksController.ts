import type { Response } from 'express';
import type { SessionAuthenticatedRequest } from '../middleware/requireSession';
import { dbPool } from '../db/pool';
import { withTransaction } from '../db/withTransaction';
import {
  convertProductQuantity,
  positiveInteger,
  ProductPackError,
  requireUuid,
} from '../services/productPackService';

class InputError extends Error {
  constructor(public readonly statusCode: number, message: string) {
    super(message);
  }
}

function objectBody(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new InputError(400, 'Expected a JSON object.');
  }
  const result = body as Record<string, unknown>;
  const extras = Object.keys(result).filter((key) => !allowed.includes(key));
  if (extras.length) throw new InputError(400, `Unexpected field(s): ${extras.join(', ')}.`);
  return result;
}

function packName(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > 120) {
    throw new InputError(400, 'name must contain 1–120 characters.');
  }
  return raw.trim();
}

function barcode(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > 120) {
    throw new InputError(400, 'barcode must contain 1–120 characters or be null.');
  }
  return raw.trim();
}

function fail(res: Response, error: unknown): void {
  if (error instanceof InputError || error instanceof ProductPackError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  const pg = error as { code?: string };
  if (pg?.code === '23505') {
    res.status(409).json({ error: 'A pack name or barcode already exists.' });
    return;
  }
  if (pg?.code === '23503' || pg?.code === '23514' || pg?.code === '22P02') {
    res.status(400).json({ error: 'Product pack violates a database validation rule.' });
    return;
  }
  console.error('F10 product pack request failed:', error);
  res.status(500).json({ error: 'Unable to process product pack request.' });
}

/** GET /api/product-packs?product_id=...; all authenticated roles may read. */
export async function listProductPacks(req: SessionAuthenticatedRequest, res: Response): Promise<void> {
  try {
    const productId = requireUuid(req.query.product_id, 'product_id');
    const result = await dbPool.query(
      `SELECT pack_id, product_id, name, qty::text AS qty, barcode,
              active, created_at, updated_at
       FROM public.product_packs
       WHERE product_id = $1
       ORDER BY active DESC, lower(name), pack_id`,
      [productId],
    );
    res.json({ items: result.rows });
  } catch (error) { fail(res, error); }
}

/** POST /api/product-packs; Manager only, enforced by router. */
export async function createProductPack(req: SessionAuthenticatedRequest, res: Response): Promise<void> {
  try {
    const body = objectBody(req.body, ['product_id', 'name', 'qty', 'barcode']);
    const productId = requireUuid(body.product_id, 'product_id');
    const name = packName(body.name);
    const quantity = positiveInteger(body.qty, 'qty');
    const code = barcode(body.barcode);

    const pack = await withTransaction(async (client) => {
      const product = await client.query<{ status: string }>(
        `SELECT status FROM public.products WHERE product_id = $1 FOR SHARE`, [productId],
      );
      if (!product.rows[0]) throw new ProductPackError(404, 'Product not found.');
      if (product.rows[0].status !== 'active') {
        throw new ProductPackError(409, 'Cannot add a pack to an archived product.');
      }
      const inserted = await client.query(
        `INSERT INTO public.product_packs (product_id, name, qty, barcode)
         VALUES ($1, $2, $3::numeric, $4)
         RETURNING pack_id, product_id, name, qty::text AS qty, barcode,
                   active, created_at, updated_at`,
        [productId, name, quantity, code],
      );
      return inserted.rows[0];
    });
    res.status(201).json({ pack });
  } catch (error) { fail(res, error); }
}

/** PATCH /api/product-packs/:id; active state only; factor and product immutable. */
export async function setProductPackActive(req: SessionAuthenticatedRequest, res: Response): Promise<void> {
  try {
    const packId = requireUuid(req.params.id, 'pack ID');
    const body = objectBody(req.body, ['active']);
    if (typeof body.active !== 'boolean') throw new InputError(400, 'active must be a boolean.');
    const pack = await withTransaction(async (client) => {
      const current = await client.query<{ product_id: string }>(
        `SELECT product_id FROM public.product_packs WHERE pack_id = $1 FOR UPDATE`,
        [packId],
      );
      if (!current.rows[0]) throw new ProductPackError(404, 'Product pack not found.');
      if (body.active) {
        const product = await client.query<{ status: string }>(
          `SELECT status FROM public.products WHERE product_id = $1 FOR SHARE`,
          [current.rows[0].product_id],
        );
        if (product.rows[0]?.status !== 'active') {
          throw new ProductPackError(409, 'Archived products cannot have active packs.');
        }
      }
      const result = await client.query(
        `UPDATE public.product_packs SET active = $2
         WHERE pack_id = $1
         RETURNING pack_id, product_id, name, qty::text AS qty, barcode,
                   active, created_at, updated_at`,
        [packId, body.active],
      );
      return result.rows[0];
    });
    res.json({ pack });
  } catch (error) { fail(res, error); }
}

/** POST /api/product-packs/convert; preview only, no stock-changing operation. */
export async function previewPackConversion(req: SessionAuthenticatedRequest, res: Response): Promise<void> {
  try {
    const body = objectBody(req.body, ['product_id', 'pack_id', 'quantity']);
    if (body.pack_id !== null && typeof body.pack_id !== 'string') {
      throw new InputError(400, 'pack_id must be a UUID or null for base units.');
    }
    const converted = await withTransaction((client) => convertProductQuantity(client, {
      product_id: requireUuid(body.product_id, 'product_id'),
      pack_id: body.pack_id as string | null,
      quantity: positiveInteger(body.quantity, 'quantity'),
    }));
    res.json({ conversion: converted });
  } catch (error) { fail(res, error); }
}

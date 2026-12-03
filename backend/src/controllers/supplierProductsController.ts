
import type { Request, Response } from 'express';
import { dbPool } from '../db/pool';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAPPING_SELECT = `
  SELECT
    sp.supplier_product_id,
    sp.supplier_id,
    s.supplier_code,
    s.name AS supplier_name,
    s.status AS supplier_status,
    sp.product_id,
    p.name AS product_name,
    p.sku AS product_sku,
    sp.supplier_sku,
    sp.pack_qty,
    sp.last_price,
    sp.lead_time_days,
    sp.preferred,
    sp.created_at,
    sp.updated_at
  FROM public.supplier_products sp
  JOIN public.suppliers s ON s.supplier_id = sp.supplier_id
  JOIN public.products p ON p.product_id = sp.product_id
`;

function validUUID(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

function validOptionalText(value: unknown): boolean {
  return value === null || value === undefined ||
    (typeof value === 'string' && value.trim().length > 0);
}

function validPackQty(value: unknown): boolean {
  const number = Number(value);
  return value !== null && value !== undefined &&
    Number.isFinite(number) && number > 0;
}

function validPrice(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0;
}

function validLeadTime(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true;
  const number = Number(value);
  return Number.isInteger(number) && number >= 0;
}

function sendDatabaseError(res: Response, error: unknown) {
  const code = (error as { code?: string })?.code;

  if (code === '23505') {
    return res.status(409).json({
      error: 'This supplier is already mapped to this product, or another preferred supplier is already assigned.',
    });
  }

  if (code === '23503') {
    return res.status(400).json({
      error: 'The selected supplier or product does not exist.',
    });
  }

  if (code === '23514' || code === '22P02' || code === '22003') {
    return res.status(400).json({
      error: 'One or more mapping values are invalid.',
    });
  }

  console.error('Supplier-product database error:', error);
  return res.status(500).json({
    error: 'Supplier-product operation failed.',
  });
}

// GET /api/supplier-products
// Optional: ?product_id=<UUID>
export async function listSupplierProducts(req: Request, res: Response) {
  const productId = req.query.product_id;

  if (productId !== undefined && !validUUID(productId)) {
    return res.status(400).json({ error: 'Invalid product_id.' });
  }

  try {
    const result = await dbPool.query(
      `${MAPPING_SELECT}
       WHERE ($1::uuid IS NULL OR sp.product_id = $1::uuid)
       ORDER BY sp.product_id, sp.preferred DESC, s.name`,
      [productId ?? null],
    );

    return res.json({
      count: result.rows.length,
      supplier_products: result.rows,
    });
  } catch (error) {
    return sendDatabaseError(res, error);
  }
}

// GET /api/supplier-products/product/:productId
export async function listProductSuppliers(req: Request, res: Response) {
  const { productId } = req.params;

  if (!validUUID(productId)) {
    return res.status(400).json({ error: 'Invalid product ID.' });
  }

  try {
    const product = await dbPool.query(
      'SELECT product_id FROM public.products WHERE product_id = $1',
      [productId],
    );

    if (product.rowCount === 0) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    const result = await dbPool.query(
      `${MAPPING_SELECT}
       WHERE sp.product_id = $1
       ORDER BY sp.preferred DESC, s.name`,
      [productId],
    );

    return res.json({
      product_id: productId,
      count: result.rows.length,
      supplier_products: result.rows,
    });
  } catch (error) {
    return sendDatabaseError(res, error);
  }
}

// POST /api/supplier-products
export async function createSupplierProduct(req: Request, res: Response) {
  const {
    supplier_id,
    product_id,
    supplier_sku,
    pack_qty = 1,
    last_price = null,
    lead_time_days = null,
    preferred = false,
  } = req.body ?? {};

  if (!validUUID(supplier_id) || !validUUID(product_id)) {
    return res.status(400).json({
      error: 'Valid supplier_id and product_id are required.',
    });
  }

  if (
    !validOptionalText(supplier_sku) ||
    !validPackQty(pack_qty) ||
    !validPrice(last_price) ||
    !validLeadTime(lead_time_days) ||
    typeof preferred !== 'boolean'
  ) {
    return res.status(400).json({
      error: 'Invalid supplier-product mapping values.',
    });
  }

  const client = await dbPool.connect();

  try {
    await client.query('BEGIN');

    // Serialize preferred-supplier changes for this product.
    await client.query(
      'SELECT product_id FROM public.products WHERE product_id = $1 FOR UPDATE',
      [product_id],
    );

    if (preferred) {
      await client.query(
        `UPDATE public.supplier_products
         SET preferred = false
         WHERE product_id = $1 AND preferred = true`,
        [product_id],
      );
    }

    const inserted = await client.query(
      `INSERT INTO public.supplier_products
        (supplier_id, product_id, supplier_sku, pack_qty,
         last_price, lead_time_days, preferred)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING supplier_product_id`,
      [
        supplier_id,
        product_id,
        supplier_sku?.trim() || null,
        pack_qty,
        last_price === '' ? null : last_price,
        lead_time_days === '' ? null : lead_time_days,
        preferred,
      ],
    );

    const result = await client.query(
      `${MAPPING_SELECT}
       WHERE sp.supplier_product_id = $1`,
      [inserted.rows[0].supplier_product_id],
    );

    await client.query('COMMIT');

    return res.status(201).json({
      supplier_product: result.rows[0],
    });
  } catch (error) {
    await client.query('ROLLBACK');
    return sendDatabaseError(res, error);
  } finally {
    client.release();
  }
}

// PATCH /api/supplier-products/:id
export async function updateSupplierProduct(req: Request, res: Response) {
  const { id } = req.params;
  const body = req.body ?? {};

  if (!validUUID(id)) {
    return res.status(400).json({ error: 'Invalid supplier-product ID.' });
  }

  const allowedFields = [
    'supplier_sku',
    'pack_qty',
    'last_price',
    'lead_time_days',
    'preferred',
  ];

  const suppliedFields = allowedFields.filter((field) =>
    Object.prototype.hasOwnProperty.call(body, field),
  );

  if (suppliedFields.length === 0) {
    return res.status(400).json({
      error: 'At least one editable mapping field is required.',
    });
  }

  if (
    ('supplier_sku' in body && !validOptionalText(body.supplier_sku)) ||
    ('pack_qty' in body && !validPackQty(body.pack_qty)) ||
    ('last_price' in body && !validPrice(body.last_price)) ||
    ('lead_time_days' in body && !validLeadTime(body.lead_time_days)) ||
    ('preferred' in body && typeof body.preferred !== 'boolean')
  ) {
    return res.status(400).json({
      error: 'Invalid supplier-product mapping values.',
    });
  }

  const client = await dbPool.connect();

  try {
    await client.query('BEGIN');

    const existing = await client.query(
      `SELECT supplier_product_id, product_id
       FROM public.supplier_products
       WHERE supplier_product_id = $1
       FOR UPDATE`,
      [id],
    );

    if (existing.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        error: 'Supplier-product mapping not found.',
      });
    }

    const productId = existing.rows[0].product_id;

    // Lock the product to serialize preferred-supplier changes.
    await client.query(
      'SELECT product_id FROM public.products WHERE product_id = $1 FOR UPDATE',
      [productId],
    );

    if (body.preferred === true) {
      await client.query(
        `UPDATE public.supplier_products
         SET preferred = false
         WHERE product_id = $1
           AND supplier_product_id <> $2
           AND preferred = true`,
        [productId, id],
      );
    }

    const columnMap: Record<string, string> = {
      supplier_sku: 'supplier_sku',
      pack_qty: 'pack_qty',
      last_price: 'last_price',
      lead_time_days: 'lead_time_days',
      preferred: 'preferred',
    };

    const values: unknown[] = [];
    const assignments = suppliedFields.map((field) => {
      let value = body[field];

      if (field === 'supplier_sku') {
        value = typeof value === 'string' ? value.trim() || null : null;
      }

      if (field === 'last_price' || field === 'lead_time_days') {
        if (value === '') value = null;
      }

      values.push(value);
      return `${columnMap[field]} = $${values.length}`;
    });

    values.push(id);

    await client.query(
      `UPDATE public.supplier_products
       SET ${assignments.join(', ')}
       WHERE supplier_product_id = $${values.length}`,
      values,
    );

    const result = await client.query(
      `${MAPPING_SELECT}
       WHERE sp.supplier_product_id = $1`,
      [id],
    );

    await client.query('COMMIT');

    return res.json({
      supplier_product: result.rows[0],
    });
  } catch (error) {
    await client.query('ROLLBACK');
    return sendDatabaseError(res, error);
  } finally {
    client.release();
  }
}

// DELETE /api/supplier-products/:id
export async function deleteSupplierProduct(req: Request, res: Response) {
  const { id } = req.params;

  if (!validUUID(id)) {
    return res.status(400).json({ error: 'Invalid supplier-product ID.' });
  }

  try {
    const result = await dbPool.query(
      `DELETE FROM public.supplier_products
       WHERE supplier_product_id = $1
       RETURNING supplier_product_id`,
      [id],
    );

    if (result.rowCount === 0) {
      return res.status(404).json({
        error: 'Supplier-product mapping not found.',
      });
    }

    return res.json({
      message: 'Supplier-product mapping deleted.',
      supplier_product_id: id,
    });
  } catch (error) {
    return sendDatabaseError(res, error);
  }
}

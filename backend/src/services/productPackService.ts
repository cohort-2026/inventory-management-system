import type { PoolClient } from 'pg';

/** F10 quantities are positive whole numbers; keep values as strings through SQL boundaries. */
const POSITIVE_INTEGER = /^[1-9][0-9]*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ProductPackError extends Error {
  constructor(public readonly statusCode: 400 | 404 | 409, message: string) {
    super(message);
    this.name = 'ProductPackError';
  }
}

export function requireUuid(value: unknown, name: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new ProductPackError(400, `${name} must be a UUID.`);
  }
  return value;
}

/** Avoid Number conversion; 60 digits leaves room for exact multiplication and NUMERIC storage. */
export function positiveInteger(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length > 60 || !POSITIVE_INTEGER.test(value)) {
    throw new ProductPackError(400, `${name} must be a positive whole-number decimal string (max 60 digits).`);
  }
  return value;
}

export function nonnegativeInteger(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length > 60 || !/^(?:0|[1-9][0-9]*)$/.test(value)) {
    throw new ProductPackError(400, `${name} must be a non-negative whole-number decimal string (max 60 digits).`);
  }
  return value;
}

export type PackConversionInput = {
  product_id: string;
  pack_id: string | null;
  quantity: string;
};

export type PackConversionResult = {
  product_id: string;
  pack_id: string | null;
  quantity: string;
  units_per_pack: string;
  base_quantity: string;
  unit_of_measure: string;
};

/**
 * The ONLY authoritative conversion path. Never trust units_per_pack/base_quantity
 * received from a browser. Caller can invoke this within its existing transaction.
 * No inventory or movement records are written here.
 */
export async function convertProductQuantity(
  client: Pick<PoolClient, 'query'>,
  input: PackConversionInput,
): Promise<PackConversionResult> {
  const productId = requireUuid(input.product_id, 'product_id');
  const packId = input.pack_id === null ? null : requireUuid(input.pack_id, 'pack_id');
  const quantity = positiveInteger(input.quantity, 'quantity');

  const productResult = await client.query<{ unit_of_measure: string; status: string }>(
    `SELECT unit_of_measure, status FROM public.products WHERE product_id = $1 FOR SHARE`,
    [productId],
  );
  const product = productResult.rows[0];
  if (!product) throw new ProductPackError(404, 'Product not found.');
  if (product.status !== 'active') throw new ProductPackError(409, 'Archived products cannot be used for new quantities.');

  let unitsPerPack = '1';
  if (packId !== null) {
    const packResult = await client.query<{ product_id: string; qty: string; active: boolean }>(
      `SELECT product_id, qty::text AS qty, active
       FROM public.product_packs WHERE pack_id = $1 FOR SHARE`,
      [packId],
    );
    const pack = packResult.rows[0];
    if (!pack) throw new ProductPackError(404, 'Product pack not found.');
    if (pack.product_id !== productId) throw new ProductPackError(400, 'The selected pack does not belong to this product.');
    if (!pack.active) throw new ProductPackError(409, 'The selected pack is inactive.');
    unitsPerPack = positiveInteger(pack.qty, 'stored pack factor');
  }

  // BigInt multiplication is exact; no IEEE-754 precision loss.
  const baseQuantity = (BigInt(quantity) * BigInt(unitsPerPack)).toString();
  if (baseQuantity.length > 100) {
    throw new ProductPackError(400, 'Converted base quantity exceeds supported precision.');
  }
  return {
    product_id: productId,
    pack_id: packId,
    quantity,
    units_per_pack: unitsPerPack,
    base_quantity: baseQuantity,
    unit_of_measure: product.unit_of_measure,
  };
}

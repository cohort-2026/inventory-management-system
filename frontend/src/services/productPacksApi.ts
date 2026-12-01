/** Read-only F10 pack lookup. Server remains authoritative for conversions on posting. */
const API_BASE = (import.meta.env.VITE_API_URL ?? 'http://localhost:5000').replace(/\/$/, '');

export type ProductPack = {
  pack_id: string;
  product_id: string;
  name: string;
  qty: string;
  barcode: string | null;
  active: boolean;
};

export async function getProductPacks(productId: string, signal?: AbortSignal): Promise<ProductPack[]> {
  const response = await fetch(`${API_BASE}/api/product-packs?product_id=${encodeURIComponent(productId)}`, {
    credentials: 'include',
    cache: 'no-store',
    signal,
    headers: { Accept: 'application/json' },
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
      ? payload.error
      : `Unable to load product packs (HTTP ${response.status}).`;
    throw new Error(message);
  }
  if (!payload || typeof payload !== 'object' || !('items' in payload) || !Array.isArray(payload.items)) {
    throw new Error('Unexpected product pack response.');
  }
  return (payload.items as ProductPack[]).filter(pack => pack.product_id === productId && pack.active);
}

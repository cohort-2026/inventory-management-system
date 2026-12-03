
const ROOT = `${
  (import.meta.env.VITE_API_URL ?? "http://localhost:5000").replace(/\/$/, "")
}/api`;

export type SupplierProduct = {
  supplier_product_id: string;
  supplier_id: string;
  supplier_code: string;
  supplier_name: string;
  supplier_status: "active" | "inactive";
  product_id: string;
  product_name: string;
  product_sku: string;
  supplier_sku: string | null;
  pack_qty: string | number;
  last_price: string | number | null;
  lead_time_days: number | null;
  preferred: boolean;
  created_at: string;
  updated_at: string;
};

export type SupplierProductInput = {
  supplier_id?: string;
  product_id?: string;
  supplier_sku?: string | null;
  pack_qty?: string | number;
  last_price?: string | number | null;
  lead_time_days?: string | number | null;
  preferred?: boolean;
};

async function request<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${ROOT}${path}`, {
    ...init,
    credentials: "include",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });

  const payload: unknown = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message =
      typeof payload === "object" &&
      payload !== null &&
      "error" in payload &&
      typeof payload.error === "string"
        ? payload.error
        : `Supplier sourcing request failed (HTTP ${response.status}).`;

    throw new Error(message);
  }

  return payload as T;
}

export async function getProductSuppliers(
  productId: string,
): Promise<SupplierProduct[]> {
  const result = await request<{
    product_id: string;
    count: number;
    supplier_products: SupplierProduct[];
  }>(`/supplier-products/product/${encodeURIComponent(productId)}`);

  return result.supplier_products;
}

export async function createSupplierProduct(
  value: Required<Pick<SupplierProductInput, "supplier_id" | "product_id">> &
    Omit<SupplierProductInput, "supplier_id" | "product_id">,
): Promise<SupplierProduct> {
  const result = await request<{ supplier_product: SupplierProduct }>(
    "/supplier-products",
    {
      method: "POST",
      body: JSON.stringify(value),
    },
  );

  return result.supplier_product;
}

export async function updateSupplierProduct(
  id: string,
  value: SupplierProductInput,
): Promise<SupplierProduct> {
  const result = await request<{ supplier_product: SupplierProduct }>(
    `/supplier-products/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify(value),
    },
  );

  return result.supplier_product;
}

export async function deleteSupplierProduct(id: string): Promise<void> {
  await request<{ message: string }>(
    `/supplier-products/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

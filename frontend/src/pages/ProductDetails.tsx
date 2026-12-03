
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  Archive,
  ArrowDownLeft,
  ArrowLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Boxes,
  CalendarClock,
  ClipboardCheck,
  Package,
  Pencil,
  RefreshCw,
  Warehouse,
} from "lucide-react";

import AppLayout from "../components/AppLayout";
import EditProductModal from "../components/EditProductModal";
import type { EditableProduct } from "../components/EditProductModal";
import type { ProductCategory } from "../components/ProductForm";
import { getProductDetails } from "../services/api";
import type {
  ProductDetailResponse,
  ProductRecentMovement,
} from "../services/api";
import {
  createSupplierProduct,
  deleteSupplierProduct,
  getProductSuppliers,
  updateSupplierProduct,
} from "../services/supplierProductsApi";
import type { SupplierProduct } from "../services/supplierProductsApi";
import { listSuppliers } from "../services/receivingApi";
import type { Supplier } from "../services/receivingApi";
import { useAuth } from "../utils/AuthContext";

const API_BASE_URL = `${
  import.meta.env.VITE_API_URL ?? "http://localhost:5000"
}/api`;

type ReorderRule = {
  reorder_rule_id: string;
  product_id: string;
  location_id: string;
  location_name: string;
  min_quantity: string | number;
  max_quantity: string | number;
};

type ReorderRulesResponse = {
  product: {
    product_id: string;
    name: string;
    sku: string;
    reorder_level: string | number;
  };
  rules: ReorderRule[];
};

type OnOrderLocation = {
  location_id: string;
  location_name: string;
  on_order: string;
};

type ReorderRuleValues = {
  min: string;
  max: string;
};

function formatQuantity(value: string | number): string {
  const number = Number(value);

  if (!Number.isFinite(number)) return String(value);

  return number.toLocaleString(undefined, {
    maximumFractionDigits: 3,
  });
}

function formatDate(value: string | null): string {
  if (!value) return "Not available";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "Not available";

  return date.toLocaleString();
}

function movementLabel(movement: ProductRecentMovement): string {
  return movement.movement_no
    ? `${movement.movement_no} - ${movement.movement_type}`
    : movement.movement_type;
}

function formatPrice(value: string | number): string {
  const number = Number(value);

  if (!Number.isFinite(number)) return String(value);

  return number.toLocaleString("en-ZA", {
    style: "currency",
    currency: "ZAR",
  });
}

export default function ProductDetails() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const [details, setDetails] = useState<ProductDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const [archiving, setArchiving] = useState(false);
  const [actionMessage, setActionMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const [editing, setEditing] = useState(false);
  const [categories, setCategories] = useState<ProductCategory[]>([]);
  const [categoriesLoading, setCategoriesLoading] = useState(false);
  const [categoriesError, setCategoriesError] = useState("");

  const [reorderRules, setReorderRules] = useState<
    Record<string, ReorderRuleValues>
  >({});
  const [reorderRulesLoading, setReorderRulesLoading] = useState(false);
  const [reorderRulesError, setReorderRulesError] = useState("");
  const [onOrderRows, setOnOrderRows] = useState<OnOrderLocation[]>([]);
  const [onOrderLoading, setOnOrderLoading] = useState(false);
  const [onOrderError, setOnOrderError] = useState("");
  const [onOrderRevision, setOnOrderRevision] = useState(0);
  const [savingRuleLocation, setSavingRuleLocation] = useState("");
  const [reorderRuleMessage, setReorderRuleMessage] = useState("");

  // F13 supplier sourcing state
  const [supplierProducts, setSupplierProducts] = useState<SupplierProduct[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplierProductsLoading, setSupplierProductsLoading] = useState(false);
  const [supplierProductsError, setSupplierProductsError] = useState("");
  const [supplierProductsMessage, setSupplierProductsMessage] = useState("");
  const [supplierProductsRevision, setSupplierProductsRevision] = useState(0);
  const [savingSupplierProduct, setSavingSupplierProduct] = useState("");
  const [deletingSupplierProduct, setDeletingSupplierProduct] = useState("");

  const [newSupplierId, setNewSupplierId] = useState("");
  const [newSupplierSku, setNewSupplierSku] = useState("");
  const [newPackQty, setNewPackQty] = useState("1");
  const [newLastPrice, setNewLastPrice] = useState("");
  const [newLeadTime, setNewLeadTime] = useState("");
  const [newPreferred, setNewPreferred] = useState(false);

  const isManager = user?.roleName === "Manager";

  const canManageStock =
    isManager || user?.roleName === "Inventory Staff";

  useEffect(() => {
    if (!id) return;

    const controller = new AbortController();

    setOnOrderLoading(true);
    setOnOrderError("");

    fetch(
      `${API_BASE_URL}/reorder/on-order?product_id=${encodeURIComponent(id)}`,
      {
        credentials: "include",
        cache: "no-store",
        signal: controller.signal,
      },
    )
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
          throw new Error(
            data.error ??
              `On-order lookup failed (HTTP ${response.status}).`,
          );
        }

        if (!Array.isArray(data.locations)) {
          throw new Error("Invalid on-order response.");
        }

        if (!controller.signal.aborted) {
          setOnOrderRows(data.locations as OnOrderLocation[]);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setOnOrderRows([]);
          setOnOrderError(
            err instanceof Error
              ? err.message
              : "Unable to load on-order quantities.",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setOnOrderLoading(false);
        }
      });

    return () => controller.abort();
  }, [id, onOrderRevision]);

  // Load supplier mappings and, for Managers, the available supplier list.
  useEffect(() => {
    if (!id) {
      setSupplierProducts([]);
      setSupplierProductsLoading(false);
      return;
    }

    // Keep a definite string for use inside the async function.
    const productId = id;
    let cancelled = false;

    async function loadSupplierSourcing(): Promise<void> {
      setSupplierProductsLoading(true);
      setSupplierProductsError("");

      try {
        const mappings = await getProductSuppliers(productId);

        if (!cancelled) {
          setSupplierProducts(mappings);
        }
      } catch (err) {
        if (!cancelled) {
          setSupplierProducts([]);
          setSupplierProductsError(
            err instanceof Error
              ? err.message
              : "Unable to load supplier sourcing.",
          );
        }
      } finally {
        if (!cancelled) {
          setSupplierProductsLoading(false);
        }
      }

      if (isManager) {
        try {
          const availableSuppliers = await listSuppliers();

          if (!cancelled) {
            setSuppliers(availableSuppliers);
          }
        } catch (err) {
          if (!cancelled) {
            setSupplierProductsError((current) =>
              current ||
              (err instanceof Error
                ? err.message
                : "Unable to load suppliers."),
            );
          }
        }
      }
    }

    void loadSupplierSourcing();

    return () => {
      cancelled = true;
    };
  }, [id, isManager, supplierProductsRevision]);

  const loadProduct = useCallback(async () => {
    if (!id) {
      setError("A product ID was not provided.");
      setDetails(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError("");

    try {
      const result = await getProductDetails(id);
      setDetails(result);
    } catch (err) {
      setDetails(null);
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load product details.",
      );
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    let cancelled = false;

    async function load(): Promise<void> {
      if (!id) {
        setError("A product ID was not provided.");
        setDetails(null);
        setLoading(false);
        return;
      }

      setLoading(true);
      setError("");

      try {
        const result = await getProductDetails(id);

        if (!cancelled) {
          setDetails(result);
        }
      } catch (err) {
        if (!cancelled) {
          setDetails(null);
          setError(
            err instanceof Error
              ? err.message
              : "Unable to load product details.",
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, [id, retryCount]);

  useEffect(() => {
    if (!editing) return;

    const controller = new AbortController();

    async function loadCategories(): Promise<void> {
      setCategoriesLoading(true);
      setCategoriesError("");

      try {
        const response = await fetch(`${API_BASE_URL}/categories`, {
          credentials: "include",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });

        const data: unknown = await response.json().catch(() => ({}));

        if (!response.ok) {
          const message =
            typeof data === "object" &&
            data !== null &&
            "error" in data &&
            typeof data.error === "string"
              ? data.error
              : `Unable to load categories (HTTP ${response.status}).`;

          throw new Error(message);
        }

        if (
          typeof data !== "object" ||
          data === null ||
          !("items" in data) ||
          !Array.isArray(data.items)
        ) {
          throw new Error("Unexpected categories response.");
        }

        const validCategories = data.items.filter(
          (item): item is ProductCategory =>
            typeof item === "object" &&
            item !== null &&
            "category_id" in item &&
            typeof item.category_id === "string" &&
            "name" in item &&
            typeof item.name === "string",
        );

        if (!controller.signal.aborted) {
          setCategories(validCategories);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setCategoriesError(
            err instanceof Error ? err.message : "Unable to load categories.",
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setCategoriesLoading(false);
        }
      }
    }

    void loadCategories();

    return () => controller.abort();
  }, [editing]);

  useEffect(() => {
    if (!id || !details) return;

    const productId = id;
    const currentDetails = details;
    const controller = new AbortController();

    async function loadReorderRules(): Promise<void> {
      setReorderRulesLoading(true);
      setReorderRulesError("");

      try {
        const response = await fetch(
          `${API_BASE_URL}/products/${encodeURIComponent(productId)}/reorder-rules`,
          {
            credentials: "include",
            signal: controller.signal,
            headers: {
              Accept: "application/json",
            },
          },
        );

        const data: unknown = await response.json().catch(() => ({}));

        if (!response.ok) {
          const message =
            typeof data === "object" &&
            data !== null &&
            "error" in data &&
            typeof data.error === "string"
              ? data.error
              : `Unable to load reorder rules (HTTP ${response.status}).`;

          throw new Error(message);
        }

        if (
          typeof data !== "object" ||
          data === null ||
          !("product" in data) ||
          !("rules" in data) ||
          !Array.isArray(data.rules)
        ) {
          throw new Error("Unexpected reorder rules response.");
        }

        const result = data as ReorderRulesResponse;
        const fallback = String(result.product.reorder_level ?? 0);

        const values: Record<string, ReorderRuleValues> = {};

        for (const location of currentDetails.locations) {
          const savedRule = result.rules.find(
            (rule) => rule.location_id === location.location_id,
          );

          values[location.location_id] = {
            min: savedRule ? String(savedRule.min_quantity) : fallback,
            max: savedRule ? String(savedRule.max_quantity) : fallback,
          };
        }

        if (!controller.signal.aborted) {
          setReorderRules(values);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setReorderRulesError(
            err instanceof Error
              ? err.message
              : "Unable to load reorder rules.",
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setReorderRulesLoading(false);
        }
      }
    }

    void loadReorderRules();

    return () => controller.abort();
  }, [id, details]);

  const editableProduct: EditableProduct | null = details
    ? {
        product_id: details.product.product_id,
        category_id: details.product.category_id,
        name: details.product.name,
        sku: details.product.sku,
        barcode: details.product.barcode ?? null,
        description: details.product.description ?? null,
        unit_of_measure: details.product.unit_of_measure,
        reorder_level: details.product.reorder_level,
        status: details.product.status === "archived" ? "archived" : "active",
      }
    : null;

  function handleProductSaved(): void {
    setEditing(false);
    setActionError("");
    setActionMessage("Product updated successfully.");
    void loadProduct();
  }

  async function handleArchive(): Promise<void> {
    if (!id || !details || !isManager) return;

    const confirmed = window.confirm(
      `Are you sure you want to archive "${details.product.name}"? This cannot be done while stock remains.`,
    );

    if (!confirmed) return;

    setArchiving(true);
    setActionError("");
    setActionMessage("");

    try {
      const response = await fetch(
        `${API_BASE_URL}/products/${encodeURIComponent(id)}/archive`,
        {
          method: "PATCH",
          credentials: "include",
          headers: {
            Accept: "application/json",
          },
        },
      );

      const data: unknown = await response.json().catch(() => ({}));

      if (!response.ok) {
        const message =
          typeof data === "object" &&
          data !== null &&
          "error" in data &&
          typeof data.error === "string"
            ? data.error
            : `Archive failed. HTTP ${response.status}`;

        throw new Error(message);
      }

      setActionMessage("Product archived successfully.");
      await loadProduct();
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : "Unable to archive product.",
      );
    } finally {
      setArchiving(false);
    }
  }

  function handleReorderRuleChange(
    locationId: string,
    field: "min" | "max",
    value: string,
  ): void {
    setReorderRules((current) => ({
      ...current,
      [locationId]: {
        ...current[locationId],
        [field]: value,
      },
    }));

    setReorderRulesError("");
    setReorderRuleMessage("");
  }

  async function handleSaveReorderRule(
    locationId: string,
  ): Promise<void> {
    if (!id || !isManager) return;

    const values = reorderRules[locationId];

    if (!values) return;

    const min = Number(values.min);
    const max = Number(values.max);

    if (
      values.min.trim() === "" ||
      values.max.trim() === "" ||
      !Number.isFinite(min) ||
      !Number.isFinite(max) ||
      min < 0 ||
      max < 0
    ) {
      setReorderRulesError(
        "Enter valid, non-negative minimum and maximum quantities.",
      );
      return;
    }

    if (max < min) {
      setReorderRulesError(
        "Maximum quantity must be greater than or equal to minimum quantity.",
      );
      return;
    }

    setSavingRuleLocation(locationId);
    setReorderRulesError("");
    setReorderRuleMessage("");

    try {
      const response = await fetch(
        `${API_BASE_URL}/products/${encodeURIComponent(id)}/reorder-rules`,
        {
          method: "PUT",
          credentials: "include",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            location_id: locationId,
            min_quantity: min,
            max_quantity: max,
          }),
        },
      );

      const data: unknown = await response.json().catch(() => ({}));

      if (!response.ok) {
        const message =
          typeof data === "object" &&
          data !== null &&
          "error" in data &&
          typeof data.error === "string"
            ? data.error
            : `Unable to save reorder rule (HTTP ${response.status}).`;

        throw new Error(message);
      }

      setReorderRuleMessage("Reorder rule saved successfully.");
    } catch (err) {
      setReorderRulesError(
        err instanceof Error
          ? err.message
          : "Unable to save reorder rule.",
      );
    } finally {
      setSavingRuleLocation("");
    }
  }

  // F13 supplier sourcing handlers
  function handleSupplierMappingChange(
    mappingId: string,
    field: "supplier_sku" | "pack_qty" | "last_price" | "lead_time_days",
    value: string,
  ): void {
    setSupplierProducts((current) =>
      current.map((mapping) =>
        mapping.supplier_product_id === mappingId
          ? { ...mapping, [field]: value }
          : mapping,
      ),
    );

    setSupplierProductsError("");
    setSupplierProductsMessage("");
  }

  async function handleSaveSupplierMapping(
    mapping: SupplierProduct,
  ): Promise<void> {
    if (!isManager) return;

    const packQty = Number(mapping.pack_qty);

    const price =
      mapping.last_price === null || String(mapping.last_price).trim() === ""
        ? null
        : Number(mapping.last_price);

    const leadTime =
      mapping.lead_time_days === null ||
      String(mapping.lead_time_days).trim() === ""
        ? null
        : Number(mapping.lead_time_days);

    if (!Number.isFinite(packQty) || packQty <= 0) {
      setSupplierProductsError("Pack quantity must be greater than zero.");
      return;
    }

    if (price !== null && (!Number.isFinite(price) || price < 0)) {
      setSupplierProductsError("Last price must be zero or greater.");
      return;
    }

    if (
      leadTime !== null &&
      (!Number.isInteger(leadTime) || leadTime < 0)
    ) {
      setSupplierProductsError(
        "Lead time must be a whole number of days, zero or greater.",
      );
      return;
    }

    setSavingSupplierProduct(mapping.supplier_product_id);
    setSupplierProductsError("");
    setSupplierProductsMessage("");

    try {
      const updated = await updateSupplierProduct(
        mapping.supplier_product_id,
        {
          supplier_sku: mapping.supplier_sku?.trim() || null,
          pack_qty: packQty,
          last_price: price,
          lead_time_days: leadTime,
        },
      );

      setSupplierProducts((current) =>
        current.map((item) =>
          item.supplier_product_id === updated.supplier_product_id
            ? updated
            : item,
        ),
      );

      setSupplierProductsMessage("Supplier details saved.");
    } catch (err) {
      setSupplierProductsError(
        err instanceof Error
          ? err.message
          : "Unable to save supplier details.",
      );
    } finally {
      setSavingSupplierProduct("");
    }
  }

  async function handleSetPreferredSupplier(
    mapping: SupplierProduct,
  ): Promise<void> {
    if (!isManager || mapping.preferred) return;

    setSavingSupplierProduct(mapping.supplier_product_id);
    setSupplierProductsError("");
    setSupplierProductsMessage("");

    try {
      const updated = await updateSupplierProduct(
        mapping.supplier_product_id,
        { preferred: true },
      );

      setSupplierProducts((current) =>
        current.map((item) => ({
          ...item,
          preferred:
            item.supplier_product_id === updated.supplier_product_id,
        })),
      );

      setSupplierProductsMessage(
        `${updated.supplier_name} is now the preferred supplier.`,
      );
    } catch (err) {
      setSupplierProductsError(
        err instanceof Error
          ? err.message
          : "Unable to update the preferred supplier.",
      );
    } finally {
      setSavingSupplierProduct("");
    }
  }

  async function handleDeleteSupplierMapping(
    mapping: SupplierProduct,
  ): Promise<void> {
    if (!isManager) return;

    const confirmed = window.confirm(
      `Remove ${mapping.supplier_name} from this product's supplier list?`,
    );

    if (!confirmed) return;

    setDeletingSupplierProduct(mapping.supplier_product_id);
    setSupplierProductsError("");
    setSupplierProductsMessage("");

    try {
      await deleteSupplierProduct(mapping.supplier_product_id);

      setSupplierProducts((current) =>
        current.filter(
          (item) =>
            item.supplier_product_id !== mapping.supplier_product_id,
        ),
      );

      setSupplierProductsMessage("Supplier mapping removed.");
    } catch (err) {
      setSupplierProductsError(
        err instanceof Error
          ? err.message
          : "Unable to remove supplier.",
      );
    } finally {
      setDeletingSupplierProduct("");
    }
  }

  async function handleAddSupplierMapping(): Promise<void> {
    if (!id || !isManager) return;

    const productId = id;
    const packQty = Number(newPackQty);
    const price =
      newLastPrice.trim() === "" ? null : Number(newLastPrice);
    const leadTime =
      newLeadTime.trim() === "" ? null : Number(newLeadTime);

    if (!newSupplierId) {
      setSupplierProductsError("Select a supplier.");
      return;
    }

    if (!Number.isFinite(packQty) || packQty <= 0) {
      setSupplierProductsError("Pack quantity must be greater than zero.");
      return;
    }

    if (price !== null && (!Number.isFinite(price) || price < 0)) {
      setSupplierProductsError("Last price must be zero or greater.");
      return;
    }

    if (
      leadTime !== null &&
      (!Number.isInteger(leadTime) || leadTime < 0)
    ) {
      setSupplierProductsError(
        "Lead time must be a whole number of days, zero or greater.",
      );
      return;
    }

    setSavingSupplierProduct("new");
    setSupplierProductsError("");
    setSupplierProductsMessage("");

    try {
      const created = await createSupplierProduct({
        supplier_id: newSupplierId,
        product_id: productId,
        supplier_sku: newSupplierSku.trim() || null,
        pack_qty: packQty,
        last_price: price,
        lead_time_days: leadTime,
        preferred: newPreferred,
      });

      setSupplierProducts((current) => [
        ...current.map((item) => ({
          ...item,
          preferred: newPreferred ? false : item.preferred,
        })),
        created,
      ]);

      setNewSupplierId("");
      setNewSupplierSku("");
      setNewPackQty("1");
      setNewLastPrice("");
      setNewLeadTime("");
      setNewPreferred(false);

      setSupplierProductsMessage("Supplier added to this product.");
    } catch (err) {
      setSupplierProductsError(
        err instanceof Error ? err.message : "Unable to add supplier.",
      );
    } finally {
      setSavingSupplierProduct("");
    }
  }

  const product = details?.product;
  const totalOnHand = details ? Number(details.summary.total_on_hand) : 0;
  const totalOnOrder = onOrderRows.reduce(
    (sum, row) => sum + Number(row.on_order),
    0,
  );
  const stockStatus = totalOnHand <= 0 ? "out" : "available";

  const inventoryLink = product
    ? `/inventory?search=${encodeURIComponent(product.sku)}`
    : "/inventory";

  const historyLink = product
    ? `/movements?product_id=${encodeURIComponent(product.product_id)}`
    : "/movements";

  return (
    <AppLayout>
      <main className="page-container product-details-page pd-page">
        <div className="pd-breadcrumbs">
          <Link to="/product_list">
            <ArrowLeft size={14} /> Products
          </Link>
          <span aria-hidden="true">/</span>
          <span>Product details</span>
        </div>

        {loading && (
          <div className="pd-state" role="status">
            <RefreshCw size={20} className="pd-spinner" aria-hidden="true" />
            Loading product details…
          </div>
        )}

        {!loading && error && (
          <div className="pd-state" role="alert">
            <h2>Unable to load product</h2>
            <p>{error}</p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setRetryCount((count) => count + 1)}
            >
              Try again
            </button>
          </div>
        )}

        {!loading && !error && details && product && (
          <>
            <section className="pd-hero" aria-labelledby="pd-product-title">
              <div className="pd-hero-main">
                <span className="pd-product-icon" aria-hidden="true">
                  <Package size={27} strokeWidth={1.7} />
                </span>

                <div className="pd-hero-text">
                  <div className="pd-eyebrow">PRODUCT PROFILE</div>
                  <h1 id="pd-product-title">{product.name}</h1>

                  <div className="pd-product-meta">
                    <span className="pd-sku">SKU: {product.sku}</span>
                    <span className="pd-meta-separator" aria-hidden="true" />
                    <span>{product.category_name || "Uncategorised"}</span>
                    <span
                      className={`pd-pill ${
                        product.status === "active"
                          ? "pd-pill-active"
                          : "pd-pill-archived"
                      }`}
                    >
                      <span className="pd-pill-dot" aria-hidden="true" />
                      {product.status === "active" ? "Active" : "Archived"}
                    </span>
                  </div>
                </div>
              </div>

              {product.status === "active" && (
                <div className="pd-hero-actions">
                  {canManageStock && (
                    <>
                      <Link
                        className="btn btn-primary"
                        to={`/adjust_stock?product_id=${encodeURIComponent(
                          product.product_id,
                        )}`}
                      >
                        <Boxes size={16} aria-hidden="true" /> Adjust stock
                      </Link>

                      <Link
                        className="btn btn-secondary"
                        to={`/transfer_stock?product_id=${encodeURIComponent(
                          product.product_id,
                        )}`}
                      >
                        <ArrowLeftRight size={16} aria-hidden="true" /> Transfer
                      </Link>
                    </>
                  )}

                  {isManager && (
                    <>
                      <button
                        className="btn btn-secondary"
                        type="button"
                        onClick={() => setEditing(true)}
                        disabled={archiving}
                      >
                        <Pencil size={16} aria-hidden="true" /> Edit product
                      </button>

                      <button
                        className="btn btn-secondary pd-archive-action"
                        type="button"
                        onClick={handleArchive}
                        disabled={archiving}
                      >
                        <Archive size={16} aria-hidden="true" />
                        {archiving ? "Archiving…" : "Archive"}
                      </button>
                    </>
                  )}
                </div>
              )}
            </section>

            {actionMessage && (
              <p className="pd-feedback pd-feedback-success" role="status">
                {actionMessage}
              </p>
            )}

            {actionError && (
              <p className="pd-feedback pd-feedback-error" role="alert">
                {actionError}
              </p>
            )}

            <section className="pd-metrics" aria-label="Product stock summary">
              <div className="pd-metric pd-metric-primary">
                <div className="pd-metric-heading">
                  <span>Total stock on hand</span>
                  <Boxes size={19} aria-hidden="true" />
                </div>

                <strong className="pd-metric-value">
                  {formatQuantity(details.summary.total_on_hand)}
                </strong>

                <div className="pd-metric-footer">
                  <span
                    className={`pd-availability pd-availability-${stockStatus}`}
                  >
                    <span className="pd-pill-dot" aria-hidden="true" />
                    {totalOnHand <= 0 ? "Out of stock" : "Stock available"}
                  </span>
                  <span>{product.unit_of_measure}</span>
                </div>
              </div>

              <div className="pd-metric">
                <div className="pd-metric-heading">
                  <span>Reorder level</span>
                  <ClipboardCheck size={19} aria-hidden="true" />
                </div>
                <strong className="pd-metric-value">
                  {formatQuantity(product.reorder_level)}
                </strong>
                <p className="pd-metric-caption">
                  Minimum configured for this product
                </p>
              </div>

              <div className="pd-metric">
                <div className="pd-metric-heading">
                  <span>Active locations</span>
                  <Warehouse size={19} aria-hidden="true" />
                </div>
                <strong className="pd-metric-value">
                  {details.locations.length}
                </strong>
                <p className="pd-metric-caption">Locations shown below</p>
              </div>

              <div className="pd-metric">
                <div className="pd-metric-heading">
                  <span>Recent movements</span>
                  <ArrowLeftRight size={19} aria-hidden="true" />
                </div>
                <strong className="pd-metric-value">
                  {details.recent_movements.length}
                </strong>
                <p className="pd-metric-caption">
                  In this recent history view
                </p>
              </div>
            </section>

            <section
              className="pd-panel f12-on-order"
              aria-labelledby="f12-product-on-order"
            >
              <div className="pd-panel-header pd-panel-header-with-action">
                <div>
                  <span className="pd-section-kicker">PURCHASING</span>
                  <h2 id="f12-product-on-order">
                    On order —{" "}
                    {onOrderLoading
                      ? "Loading…"
                      : onOrderError
                        ? "Unavailable"
                        : formatQuantity(totalOnOrder)}
                  </h2>
                  <p>
                    Outstanding issued purchase orders only. Not included in
                    on-hand inventory.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setOnOrderRevision((n) => n + 1)}
                  disabled={onOrderLoading}
                >
                  Refresh
                </button>
              </div>

              {onOrderLoading && (
                <p className="pd-empty" role="status">
                  Loading purchase order quantities…
                </p>
              )}

              {onOrderError && (
                <p className="pd-feedback pd-feedback-error" role="alert">
                  {onOrderError}
                </p>
              )}

              {!onOrderLoading &&
                !onOrderError &&
                onOrderRows.length === 0 && (
                  <p className="pd-empty">
                    No outstanding issued purchase orders for this product.
                  </p>
                )}

              {!onOrderLoading &&
                !onOrderError &&
                onOrderRows.length > 0 && (
                  <div className="pd-table-scroll">
                    <table className="data-table pd-table">
                      <thead>
                        <tr>
                          <th>Destination</th>
                          <th className="pd-numeric">
                            Outstanding base units
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {onOrderRows.map((row) => (
                          <tr key={row.location_id}>
                            <td>{row.location_name}</td>
                            <td className="pd-numeric">
                              {formatQuantity(row.on_order)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
            </section>

            {/* F13: Supplier sourcing */}
            <section
              className="pd-panel pd-table-panel"
              aria-labelledby="pd-suppliers-heading"
            >
              <div className="pd-panel-header pd-panel-header-with-action">
                <div>
                  <span className="pd-section-kicker">PURCHASING</span>
                  <h2 id="pd-suppliers-heading">Supplier sourcing</h2>
                  <p>
                    Supplier-specific product codes, pack quantities, prices
                    and lead times.
                  </p>
                </div>

                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    setSupplierProductsRevision((revision) => revision + 1)
                  }
                  disabled={supplierProductsLoading}
                >
                  Refresh
                </button>
              </div>

              {supplierProductsMessage && (
                <p className="pd-feedback pd-feedback-success" role="status">
                  {supplierProductsMessage}
                </p>
              )}

              {supplierProductsError && (
                <p className="pd-feedback pd-feedback-error" role="alert">
                  {supplierProductsError}
                </p>
              )}

              {supplierProductsLoading ? (
                <p className="pd-empty" role="status">
                  Loading supplier information…
                </p>
              ) : supplierProducts.length === 0 ? (
                <p className="pd-empty">
                  No suppliers have been linked to this product yet.
                </p>
              ) : (
                <div className="pd-table-scroll">
                  <table className="data-table pd-table">
                    <thead>
                      <tr>
                        <th>Supplier</th>
                        <th>Supplier SKU</th>
                        <th className="pd-numeric">Pack quantity</th>
                        <th className="pd-numeric">Last price (ZAR)</th>
                        <th className="pd-numeric">Lead time (days)</th>
                        <th>Preferred</th>
                        {isManager && <th>Actions</th>}
                      </tr>
                    </thead>

                    <tbody>
                      {supplierProducts.map((mapping) => {
                        const saving =
                          savingSupplierProduct ===
                          mapping.supplier_product_id;

                        const deleting =
                          deletingSupplierProduct ===
                          mapping.supplier_product_id;

                        return (
                          <tr key={mapping.supplier_product_id}>
                            <td>
                              <strong>{mapping.supplier_name}</strong>
                              <div className="pd-code">
                                {mapping.supplier_code}
                              </div>
                              {mapping.supplier_status !== "active" && (
                                <span className="pd-pill pd-pill-archived">
                                  Inactive supplier
                                </span>
                              )}
                            </td>

                            <td>
                              {isManager ? (
                                <input
                                  type="text"
                                  aria-label={`Supplier SKU for ${mapping.supplier_name}`}
                                  value={mapping.supplier_sku ?? ""}
                                  onChange={(event) =>
                                    handleSupplierMappingChange(
                                      mapping.supplier_product_id,
                                      "supplier_sku",
                                      event.target.value,
                                    )
                                  }
                                  disabled={saving || deleting}
                                />
                              ) : (
                                mapping.supplier_sku || "—"
                              )}
                            </td>

                            <td className="pd-numeric">
                              {isManager ? (
                                <input
                                  type="number"
                                  min="0.0001"
                                  step="any"
                                  aria-label={`Pack quantity for ${mapping.supplier_name}`}
                                  value={String(mapping.pack_qty)}
                                  onChange={(event) =>
                                    handleSupplierMappingChange(
                                      mapping.supplier_product_id,
                                      "pack_qty",
                                      event.target.value,
                                    )
                                  }
                                  disabled={saving || deleting}
                                />
                              ) : (
                                formatQuantity(mapping.pack_qty)
                              )}
                            </td>

                            <td className="pd-numeric">
                              {isManager ? (
                                <input
                                  type="number"
                                  min="0"
                                  step="any"
                                  aria-label={`Last price for ${mapping.supplier_name}`}
                                  value={mapping.last_price ?? ""}
                                  onChange={(event) =>
                                    handleSupplierMappingChange(
                                      mapping.supplier_product_id,
                                      "last_price",
                                      event.target.value,
                                    )
                                  }
                                  disabled={saving || deleting}
                                />
                              ) : mapping.last_price === null ? (
                                "Not recorded"
                              ) : (
                                formatPrice(mapping.last_price)
                              )}
                            </td>

                            <td className="pd-numeric">
                              {isManager ? (
                                <input
                                  type="number"
                                  min="0"
                                  step="1"
                                  aria-label={`Lead time for ${mapping.supplier_name}`}
                                  value={mapping.lead_time_days ?? ""}
                                  onChange={(event) =>
                                    handleSupplierMappingChange(
                                      mapping.supplier_product_id,
                                      "lead_time_days",
                                      event.target.value,
                                    )
                                  }
                                  disabled={saving || deleting}
                                />
                              ) : (
                                mapping.lead_time_days ?? "Not recorded"
                              )}
                            </td>

                            <td>
                              {mapping.preferred ? (
                                <span className="pd-pill pd-pill-active">
                                  Preferred
                                </span>
                              ) : isManager ? (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() =>
                                    void handleSetPreferredSupplier(mapping)
                                  }
                                  disabled={saving || deleting}
                                >
                                  Set preferred
                                </button>
                              ) : (
                                "No"
                              )}
                            </td>

                            {isManager && (
                              <td>
                                <div className="pd-supplier-actions">
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-sm"
                                    onClick={() =>
                                      void handleSaveSupplierMapping(mapping)
                                    }
                                    disabled={saving || deleting}
                                  >
                                    {saving ? "Saving…" : "Save"}
                                  </button>

                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    onClick={() =>
                                      void handleDeleteSupplierMapping(mapping)
                                    }
                                    disabled={saving || deleting}
                                  >
                                    {deleting ? "Removing…" : "Remove"}
                                  </button>
                                </div>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {isManager && (
                <div className="pd-description">
                  <h3>Add supplier to this product</h3>

                  <div className="pd-info-grid">
                    <div>
                      <label htmlFor="pd-new-supplier">Supplier</label>
                      <select
                        id="pd-new-supplier"
                        value={newSupplierId}
                        onChange={(event) =>
                          setNewSupplierId(event.target.value)
                        }
                        disabled={savingSupplierProduct === "new"}
                      >
                        <option value="">Select an active supplier</option>
                        {suppliers
                          .filter(
                            (supplier) =>
                              supplier.status === "active" &&
                              !supplierProducts.some(
                                (mapping) =>
                                  mapping.supplier_id === supplier.supplier_id,
                              ),
                          )
                          .map((supplier) => (
                            <option
                              key={supplier.supplier_id}
                              value={supplier.supplier_id}
                            >
                              {supplier.name} ({supplier.supplier_code})
                            </option>
                          ))}
                      </select>
                    </div>

                    <div>
                      <label htmlFor="pd-new-supplier-sku">
                        Supplier SKU
                      </label>
                      <input
                        id="pd-new-supplier-sku"
                        type="text"
                        value={newSupplierSku}
                        onChange={(event) =>
                          setNewSupplierSku(event.target.value)
                        }
                        placeholder="Optional"
                        disabled={savingSupplierProduct === "new"}
                      />
                    </div>

                    <div>
                      <label htmlFor="pd-new-pack-qty">Pack quantity</label>
                      <input
                        id="pd-new-pack-qty"
                        type="number"
                        min="0.0001"
                        step="any"
                        value={newPackQty}
                        onChange={(event) =>
                          setNewPackQty(event.target.value)
                        }
                        disabled={savingSupplierProduct === "new"}
                      />
                    </div>

                    <div>
                      <label htmlFor="pd-new-last-price">
                        Last price (ZAR)
                      </label>
                      <input
                        id="pd-new-last-price"
                        type="number"
                        min="0"
                        step="any"
                        value={newLastPrice}
                        onChange={(event) =>
                          setNewLastPrice(event.target.value)
                        }
                        placeholder="Optional"
                        disabled={savingSupplierProduct === "new"}
                      />
                    </div>

                    <div>
                      <label htmlFor="pd-new-lead-time">
                        Lead time (days)
                      </label>
                      <input
                        id="pd-new-lead-time"
                        type="number"
                        min="0"
                        step="1"
                        value={newLeadTime}
                        onChange={(event) =>
                          setNewLeadTime(event.target.value)
                        }
                        placeholder="Optional"
                        disabled={savingSupplierProduct === "new"}
                      />
                    </div>
                  </div>

                  <label>
                    <input
                      type="checkbox"
                      checked={newPreferred}
                      onChange={(event) =>
                        setNewPreferred(event.target.checked)
                      }
                      disabled={savingSupplierProduct === "new"}
                    />{" "}
                    Set as preferred supplier
                  </label>

                  <div style={{ marginTop: "1rem" }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void handleAddSupplierMapping()}
                      disabled={savingSupplierProduct === "new"}
                    >
                      {savingSupplierProduct === "new"
                        ? "Adding supplier…"
                        : "Add supplier"}
                    </button>
                  </div>
                </div>
              )}
            </section>

            <div className="pd-grid">
              <section
                className="pd-panel pd-overview"
                aria-labelledby="pd-overview-heading"
              >
                <div className="pd-panel-header">
                  <div>
                    <span className="pd-section-kicker">MASTER DATA</span>
                    <h2 id="pd-overview-heading">Product information</h2>
                  </div>
                  <Package
                    size={19}
                    className="pd-panel-icon"
                    aria-hidden="true"
                  />
                </div>

                <dl className="pd-info-grid">
                  <div>
                    <dt>Category</dt>
                    <dd>{product.category_name || "Uncategorised"}</dd>
                  </div>
                  <div>
                    <dt>Unit of measure</dt>
                    <dd>{product.unit_of_measure}</dd>
                  </div>
                  <div>
                    <dt>SKU</dt>
                    <dd className="pd-code">{product.sku}</dd>
                  </div>
                  <div>
                    <dt>Barcode</dt>
                    <dd className="pd-code">
                      {product.barcode?.trim() || "Not assigned"}
                    </dd>
                  </div>
                  <div>
                    <dt>Reorder level</dt>
                    <dd>{formatQuantity(product.reorder_level)}</dd>
                  </div>
                </dl>

                <div className="pd-description">
                  <h3>Description</h3>
                  <p>
                    {product.description?.trim() ||
                      "No description has been added for this product."}
                  </p>
                </div>
              </section>

              <section
                className="pd-panel pd-activity"
                aria-labelledby="pd-activity-heading"
              >
                <div className="pd-panel-header">
                  <div>
                    <span className="pd-section-kicker">TIMELINE</span>
                    <h2 id="pd-activity-heading">Product activity</h2>
                  </div>
                  <CalendarClock
                    size={19}
                    className="pd-panel-icon"
                    aria-hidden="true"
                  />
                </div>

                <dl className="pd-activity-list">
                  <div>
                    <dt>Last received</dt>
                    <dd>{formatDate(details.summary.last_received_at)}</dd>
                  </div>
                  <div>
                    <dt>Last stock count</dt>
                    <dd>{formatDate(details.summary.last_count_at)}</dd>
                  </div>
                  <div>
                    <dt>Created</dt>
                    <dd>{formatDate(product.created_at)}</dd>
                  </div>
                  <div>
                    <dt>Last updated</dt>
                    <dd>{formatDate(product.updated_at)}</dd>
                  </div>
                </dl>
              </section>
            </div>

            <section
              className="pd-panel pd-table-panel"
              aria-labelledby="pd-locations-heading"
            >
              <div className="pd-panel-header pd-panel-header-with-action">
                <div>
                  <span className="pd-section-kicker">DISTRIBUTION</span>
                  <h2 id="pd-locations-heading">Stock by location</h2>
                  <p>
                    Live balances and location-specific reorder thresholds.
                  </p>
                </div>

                <Link to={inventoryLink} className="pd-text-action">
                  Open inventory <ArrowUpRight size={15} aria-hidden="true" />
                </Link>
              </div>

              {details.locations.length === 0 ? (
                <div className="pd-empty">
                  No active locations were found.
                </div>
              ) : reorderRulesLoading ? (
                <div className="pd-empty" role="status">
                  Loading location reorder rules…
                </div>
              ) : reorderRulesError ? (
                <div className="pd-state" role="alert">
                  <p>{reorderRulesError}</p>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      setReorderRules({});
                      setReorderRulesError("");
                      setRetryCount((count) => count + 1);
                    }}
                  >
                    Retry
                  </button>
                </div>
              ) : (
                <>
                  {reorderRuleMessage && (
                    <p
                      className="pd-feedback pd-feedback-success"
                      role="status"
                    >
                      {reorderRuleMessage}
                    </p>
                  )}

                  <div className="pd-table-scroll">
                    <table className="data-table pd-table">
                      <thead>
                        <tr>
                          <th>Location</th>
                          <th>Location code</th>
                          <th className="pd-numeric">On hand</th>
                          <th className="pd-numeric">Minimum</th>
                          <th className="pd-numeric">Maximum</th>
                          {isManager && <th>Action</th>}
                        </tr>
                      </thead>

                      <tbody>
                        {details.locations.map((location) => {
                          const values = reorderRules[location.location_id];

                          return (
                            <tr key={location.location_id}>
                              <td>
                                <span className="pd-table-primary">
                                  <Warehouse size={15} aria-hidden="true" />
                                  {location.location_name}
                                </span>
                              </td>

                              <td>
                                <span className="pd-code">
                                  {location.location_code}
                                </span>
                              </td>

                              <td className="pd-numeric pd-quantity">
                                {formatQuantity(location.quantity)}
                              </td>

                              <td className="pd-numeric">
                                {isManager ? (
                                  <input
                                    type="number"
                                    min="0"
                                    step="any"
                                    aria-label={`Minimum reorder quantity for ${location.location_name}`}
                                    value={values?.min ?? ""}
                                    disabled={
                                      !values ||
                                      savingRuleLocation === location.location_id
                                    }
                                    onChange={(event) =>
                                      handleReorderRuleChange(
                                        location.location_id,
                                        "min",
                                        event.target.value,
                                      )
                                    }
                                  />
                                ) : (
                                  formatQuantity(
                                    values?.min ?? product.reorder_level,
                                  )
                                )}
                              </td>

                              <td className="pd-numeric">
                                {isManager ? (
                                  <input
                                    type="number"
                                    min="0"
                                    step="any"
                                    aria-label={`Maximum reorder quantity for ${location.location_name}`}
                                    value={values?.max ?? ""}
                                    disabled={
                                      !values ||
                                      savingRuleLocation === location.location_id
                                    }
                                    onChange={(event) =>
                                      handleReorderRuleChange(
                                        location.location_id,
                                        "max",
                                        event.target.value,
                                      )
                                    }
                                  />
                                ) : (
                                  formatQuantity(
                                    values?.max ?? product.reorder_level,
                                  )
                                )}
                              </td>

                              {isManager && (
                                <td>
                                  <button
                                    type="button"
                                    className="btn btn-primary"
                                    disabled={
                                      !values ||
                                      savingRuleLocation === location.location_id
                                    }
                                    onClick={() =>
                                      void handleSaveReorderRule(
                                        location.location_id,
                                      )
                                    }
                                  >
                                    {savingRuleLocation === location.location_id
                                      ? "Saving…"
                                      : "Save"}
                                  </button>
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>

            <section
              className="pd-panel pd-table-panel"
              aria-labelledby="pd-movements-heading"
            >
              <div className="pd-panel-header pd-panel-header-with-action">
                <div>
                  <span className="pd-section-kicker">AUDIT TRAIL</span>
                  <h2 id="pd-movements-heading">Recent stock movements</h2>
                  <p>Latest recorded transactions for this product.</p>
                </div>

                <Link to={historyLink} className="pd-text-action">
                  Full history <ArrowUpRight size={15} aria-hidden="true" />
                </Link>
              </div>

              {details.recent_movements.length === 0 ? (
                <div className="pd-empty">
                  No stock movements have been recorded for this product.
                </div>
              ) : (
                <div className="pd-table-scroll">
                  <table className="data-table pd-table pd-movement-table">
                    <thead>
                      <tr>
                        <th>Movement</th>
                        <th>Date</th>
                        <th>Location</th>
                        <th className="pd-numeric">Change</th>
                        <th className="pd-numeric">Balance after</th>
                        <th>Recorded by</th>
                        <th>Reason</th>
                      </tr>
                    </thead>

                    <tbody>
                      {details.recent_movements.map((movement) => (
                        <tr key={movement.movement_id}>
                          <td>
                            <Link
                              className="pd-movement-link"
                              to={historyLink}
                            >
                              {movementLabel(movement)}
                            </Link>
                          </td>

                          <td>{formatDate(movement.created_at)}</td>
                          <td>{movement.location_name || "Not available"}</td>

                          <td className="pd-numeric">
                            <span
                              className={`pd-change ${
                                Number(movement.quantity_change) >= 0
                                  ? "pd-change-in"
                                  : "pd-change-out"
                              }`}
                            >
                              {Number(movement.quantity_change) >= 0 ? (
                                <ArrowDownLeft size={13} aria-hidden="true" />
                              ) : (
                                <ArrowUpRight size={13} aria-hidden="true" />
                              )}

                              {Number(movement.quantity_change) > 0 ? "+" : ""}
                              {formatQuantity(movement.quantity_change)}
                            </span>
                          </td>

                          <td className="pd-numeric pd-quantity">
                            {formatQuantity(movement.quantity_after)}
                          </td>

                          <td>{movement.user_name || "Not available"}</td>
                          <td>{movement.reason || "Not specified"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}

        {editing && isManager && editableProduct && (
          <EditProductModal
            key={editableProduct.product_id}
            product={editableProduct}
            categories={categories}
            categoriesLoading={categoriesLoading}
            categoriesError={categoriesError}
            onClose={() => setEditing(false)}
            onSaved={handleProductSaved}
          />
        )}
      </main>
    </AppLayout>
  );
}

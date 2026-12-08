
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Html5Qrcode,
  Html5QrcodeSupportedFormats,
} from 'html5-qrcode';

import AppLayout from '../components/AppLayout';
import { useAuth } from '../utils/AuthContext';
import PageHeader from '../components/PageHeader';
import DataTable from '../components/DataTable';
import Pagination from '../components/Pagination';
import EditProductModal from '../components/EditProductModal';
import type { EditableProduct } from '../components/EditProductModal';
import type { ProductCategory } from '../components/ProductForm';

type Product = {
  product_id: string;
  category_id: string;
  name: string;
  sku: string;
  barcode: string | null;
  description: string | null;
  unit_of_measure: string;
  reorder_level: string | number;
  status: 'active' | 'archived';
  created_at: string;
  updated_at: string;
};

type ProductListResponse = {
  items: Product[];
  total: number;
  page: number;
  pageSize: number;
};

type BarcodeLookupResponse = {
  product?: Product;
  error?: string;
};

type StatusFilter = 'active' | 'archived' | 'all';

const API_URL =
  import.meta.env.VITE_API_URL ??
  'http://localhost:5000';

const PAGE_SIZE = 20;

export default function ProductList() {
  const navigate = useNavigate();
  const { user } = useAuth();

  const canEditProduct =
    user?.roleName === 'Manager' ||
    user?.roleName === 'Inventory Staff';

  const canCreateProduct = canEditProduct;

  const [products, setProducts] = useState<Product[]>([]);
  const [search, setSearch] = useState('');
  const [status, setStatus] =
    useState<StatusFilter>('active');

  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [exportLoading, setExportLoading] = useState(false);
  const [exportError, setExportError] = useState('');

  const [barcodeInput, setBarcodeInput] = useState('');
  const [barcodeLoading, setBarcodeLoading] = useState(false);
  const [barcodeError, setBarcodeError] = useState('');

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraLoading, setCameraLoading] = useState(false);
  const [cameraError, setCameraError] = useState('');

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const scanProcessingRef = useRef(false);

  const [selectedProduct, setSelectedProduct] =
    useState<EditableProduct | null>(null);

  const [categories, setCategories] =
    useState<ProductCategory[]>([]);

  const [categoriesError, setCategoriesError] = useState('');
  const [categoriesLoading, setCategoriesLoading] =
    useState(true);

  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();

    async function loadCategories() {
      setCategoriesLoading(true);
      setCategoriesError('');

      try {
        const response = await fetch(
          `${API_URL}/api/categories`,
          {
            credentials: 'include',
            signal: controller.signal,
          },
        );

        if (!response.ok) {
          throw new Error(
            `Unable to load categories (HTTP ${response.status}).`,
          );
        }

        const data: unknown = await response.json();

        if (
          !data ||
          typeof data !== 'object' ||
          !('items' in data) ||
          !Array.isArray(data.items)
        ) {
          throw new Error('Unexpected categories response.');
        }

        const validCategories = data.items.filter(
          (item): item is ProductCategory =>
            item !== null &&
            typeof item === 'object' &&
            typeof item.category_id === 'string' &&
            typeof item.name === 'string',
        );

        if (!controller.signal.aborted) {
          setCategories(validCategories);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setCategoriesError(
            error instanceof Error
              ? error.message
              : 'Unable to load categories.',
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
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    async function loadProducts() {
      setLoading(true);
      setError('');

      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(PAGE_SIZE),
      });

      const trimmedSearch = search.trim();

      if (trimmedSearch) {
        params.set('search', trimmedSearch);
      }

      if (status === 'active') {
        params.set('status', 'active');
      } else if (status === 'archived') {
        params.set('status', 'archived');
      } else {
        params.set('includeArchived', 'true');
      }

      try {
        const response = await fetch(
          `${API_URL}/api/products?${params.toString()}`,
          {
            credentials: 'include',
            cache: 'no-store',
            signal: controller.signal,
          },
        );

        const body: unknown =
          await response.json().catch(() => ({}));

        if (!response.ok) {
          const serverError =
            body &&
            typeof body === 'object' &&
            'error' in body &&
            typeof body.error === 'string'
              ? body.error
              : `Unable to load products (HTTP ${response.status}).`;

          throw new Error(serverError);
        }

        const data = body as ProductListResponse;

        if (
          !Array.isArray(data.items) ||
          typeof data.total !== 'number'
        ) {
          throw new Error(
            'The products API returned an unexpected response.',
          );
        }

        if (!controller.signal.aborted) {
          setProducts(data.items);
          setTotal(data.total);
        }
      } catch (err) {
        if (controller.signal.aborted) {
          return;
        }

        setProducts([]);
        setTotal(0);

        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load products.',
        );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void loadProducts();

    return () => controller.abort();
  }, [page, search, status, refreshKey]);

  async function handleExportProducts(): Promise<void> {
    if (exportLoading) return;

    setExportLoading(true);
    setExportError('');

    const params = new URLSearchParams();
    const trimmedSearch = search.trim();

    if (trimmedSearch) {
      params.set('search', trimmedSearch);
    }

    if (status === 'active') {
      params.set('status', 'active');
    } else if (status === 'archived') {
      params.set('status', 'archived');
    } else {
      params.set('includeArchived', 'true');
    }

    try {
      const response = await fetch(
        `${API_URL}/api/products/export.csv?${params.toString()}`,
        {
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
          headers: {
            Accept: 'text/csv',
          },
        },
      );

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));

        throw new Error(
          body.error ||
            `Product export failed (HTTP ${response.status}).`,
        );
      }

      const blob = await response.blob();
      const downloadUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');

      link.href = downloadUrl;
      link.download = 'products.csv';

      document.body.appendChild(link);
      link.click();
      link.remove();

      URL.revokeObjectURL(downloadUrl);
    } catch (err) {
      setExportError(
        err instanceof Error
          ? err.message
          : 'Unable to export products.',
      );
    } finally {
      setExportLoading(false);
    }
  }

  async function handleBarcodeLookup(
    scannedBarcode?: string,
  ): Promise<void> {
    const barcode = (scannedBarcode ?? barcodeInput).trim();

    if (!barcode || barcodeLoading) {
      return;
    }

    setBarcodeLoading(true);
    setBarcodeError('');

    try {
      const response = await fetch(
        `${API_URL}/api/products/lookup?barcode=${encodeURIComponent(barcode)}`,
        {
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
          headers: {
            Accept: 'application/json',
          },
        },
      );

      const body: BarcodeLookupResponse = await response
        .json()
        .catch(() => ({} as BarcodeLookupResponse));

      if (!response.ok) {
        setBarcodeError(
          body.error ||
            `Barcode lookup failed (HTTP ${response.status}).`,
        );
        return;
      }

      if (!body.product?.product_id) {
        setBarcodeError(
          'The lookup returned an invalid product.',
        );
        return;
      }

      setBarcodeInput('');

      navigate(
        `/products/${encodeURIComponent(body.product.product_id)}`,
      );
    } catch (error) {
      setBarcodeError(
        error instanceof Error
          ? error.message
          : 'Unable to look up barcode.',
      );
    } finally {
      setBarcodeLoading(false);
    }
  }

  async function stopCameraScanner(): Promise<void> {
    const scanner = scannerRef.current;

    if (!scanner) {
      setCameraActive(false);
      return;
    }

    scannerRef.current = null;
    setCameraActive(false);

    try {
      await scanner.stop();
    } catch {
      // The scanner may already have stopped.
    }

    try {
      scanner.clear();
    } catch {
      // The scanner may already have cleared.
    }
  }

  async function startCameraScanner(): Promise<void> {
    if (cameraLoading || cameraActive || barcodeLoading) {
      return;
    }

    setCameraError('');
    setBarcodeError('');
    setCameraLoading(true);
    scanProcessingRef.current = false;

    try {
      const scanner = new Html5Qrcode(
        'barcode-camera-reader',
        {
          formatsToSupport: [
            Html5QrcodeSupportedFormats.QR_CODE,
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.EAN_8,
            Html5QrcodeSupportedFormats.UPC_A,
            Html5QrcodeSupportedFormats.UPC_E,
            Html5QrcodeSupportedFormats.CODE_128,
            Html5QrcodeSupportedFormats.CODE_39,
            Html5QrcodeSupportedFormats.CODABAR,
            Html5QrcodeSupportedFormats.ITF,
          ],
          verbose: false,
        },
      );

      scannerRef.current = scanner;

      await scanner.start(
        { facingMode: 'environment' },
        {
          fps: 10,
          qrbox: {
            width: 250,
            height: 120,
          },
          aspectRatio: 1.5,
        },
        (decodedText) => {
          if (scanProcessingRef.current) {
            return;
          }

          scanProcessingRef.current = true;

          setBarcodeInput(decodedText);
          setCameraError('');

          void stopCameraScanner();
          void handleBarcodeLookup(decodedText);
        },
        () => {
          // No barcode detected in this frame.
        },
      );

      setCameraActive(true);
    } catch (error) {
      const scanner = scannerRef.current;
      scannerRef.current = null;

      if (scanner) {
        try {
          await scanner.stop();
        } catch {
          // Camera may not have started.
        }

        try {
          scanner.clear();
        } catch {
          // Ignore cleanup errors.
        }
      }

      setCameraActive(false);

      setCameraError(
        error instanceof Error
          ? error.message
          : 'Unable to start the camera. Check camera permissions.',
      );
    } finally {
      setCameraLoading(false);
    }
  }

  useEffect(() => {
    return () => {
      const scanner = scannerRef.current;

      if (scanner) {
        scannerRef.current = null;

        void scanner.stop()
          .then(() => scanner.clear())
          .catch(() => {
            try {
              scanner.clear();
            } catch {
              // Ignore cleanup errors.
            }
          });
      }
    };
  }, []);

  const totalPages = Math.max(
    1,
    Math.ceil(total / PAGE_SIZE),
  );

  const firstItem =
    total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;

  const lastItem = Math.min(
    page * PAGE_SIZE,
    total,
  );

  function resetFilters() {
    setSearch('');
    setStatus('active');
    setPage(1);
  }

  function getCategoryName(categoryId: string): string {
    const category = categories.find(
      (item) => item.category_id === categoryId,
    );

    return category?.name || 'Uncategorised';
  }

  return (
    <AppLayout>
      <div className="product-list-page">
        <PageHeader
          title="Products"
          actions={
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void handleExportProducts()}
                disabled={exportLoading}
              >
                {exportLoading ? 'Exporting...' : 'Export CSV'}
              </button>

              {canCreateProduct && (
                <Link
                  to="/products/new"
                  className="btn btn-primary"
                >
                  + Create Product
                </Link>
              )}
            </>
          }
        />

        {exportError && (
          <p className="field-error" role="alert">
            {exportError}
          </p>
        )}

        <section
          aria-label="Barcode lookup"
          style={{
            marginBottom: '20px',
            padding: '16px',
            border: '1px solid #ddd',
            borderRadius: '8px',
          }}
        >
          <h2 style={{ marginTop: 0 }}>
            Barcode Scanner
          </h2>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              void handleBarcodeLookup();
            }}
            style={{
              display: 'flex',
              gap: '12px',
              alignItems: 'flex-end',
              flexWrap: 'wrap',
              marginBottom: '12px',
            }}
          >
            <div style={{ flex: '1', minWidth: '220px' }}>
              <label
                htmlFor="barcode-lookup"
                className="field-label"
              >
                Scan or enter product barcode
              </label>

              <input
                id="barcode-lookup"
                className="field-input"
                type="text"
                value={barcodeInput}
                placeholder="Scan barcode and press Enter"
                maxLength={100}
                autoComplete="off"
                onChange={(event) => {
                  setBarcodeInput(event.target.value);
                  setBarcodeError('');
                }}
              />
            </div>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={
                barcodeLoading || !barcodeInput.trim()
              }
            >
              {barcodeLoading ? 'Looking up...' : 'Find Product'}
            </button>

            {!cameraActive && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void startCameraScanner()}
                disabled={cameraLoading || barcodeLoading}
              >
                {cameraLoading
                  ? 'Starting camera...'
                  : 'Use Camera'}
              </button>
            )}

            {cameraActive && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void stopCameraScanner()}
              >
                Stop Camera
              </button>
            )}
          </form>

          {barcodeError && (
            <p
              role="alert"
              className="field-error"
              style={{ marginBottom: '12px' }}
            >
              {barcodeError}
            </p>
          )}

          {cameraError && (
            <p
              role="alert"
              className="field-error"
              style={{ marginBottom: '12px' }}
            >
              {cameraError}
            </p>
          )}

          <div
            id="barcode-camera-reader"
            style={{
              width: '100%',
              maxWidth: '500px',
              marginTop: '12px',
              display: cameraActive || cameraLoading
                ? 'block'
                : 'none',
            }}
          />

          {cameraActive && (
            <p
              role="status"
              style={{ marginTop: '10px' }}
            >
              Camera active. Position the product barcode
              inside the scanning area.
            </p>
          )}

          {!cameraActive && !cameraLoading && (
            <p
              style={{
                fontSize: '13px',
                color: '#666',
                marginBottom: 0,
              }}
            >
              You can use a USB barcode scanner, enter a
              barcode manually, or scan using your device camera.
            </p>
          )}
        </section>

        <div
          className="filter-bar"
          role="search"
        >
          <div className="product-list-search-field">
            <label
              className="field-label"
              htmlFor="product-search"
            >
              Search products
            </label>

            <input
              id="product-search"
              className="field-input"
              type="search"
              placeholder="Search by name or SKU..."
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
            />
          </div>

          <div className="product-list-status-field">
            <label
              className="field-label"
              htmlFor="product-status"
            >
              Product status
            </label>

            <select
              id="product-status"
              className="field-select"
              value={status}
              onChange={(event) => {
                setStatus(
                  event.target.value as StatusFilter,
                );
                setPage(1);
              }}
            >
              <option value="active">Active</option>
              <option value="archived">Archived</option>
              <option value="all">All statuses</option>
            </select>
          </div>

          <div
            style={{ alignSelf: 'end' }}
            className="product-list-filter-actions"
          >
            <button
              type="button"
              className="btn btn-secondary"
              onClick={resetFilters}
            >
              Clear Filters
            </button>
          </div>
        </div>

        {error && (
          <p
            className="field-error"
            role="alert"
          >
            {error}
          </p>
        )}

        {!loading && categoriesError && (
          <p
            className="field-error"
            role="status"
          >
            Category names could not be loaded. Some products may show as
            Uncategorised.
          </p>
        )}

        {loading ? (
          <div
            className="card card-body"
            role="status"
            aria-live="polite"
          >
            Loading products...
          </div>
        ) : !error ? (
          <>
            <DataTable
              columns={[
                {
                  header: 'Product',
                  render: (product) => (
                    <Link
                      to={`/products/${encodeURIComponent(
                        product.product_id,
                      )}`}
                    >
                      {product.name}
                    </Link>
                  ),
                },
                {
                  header: 'SKU',
                  render: (product) => product.sku,
                  mono: true,
                },
                {
                  header: 'Barcode',
                  render: (product) => product.barcode || '—',
                  mono: true,
                },
                {
                  header: 'Category',
                  render: (product) =>
                    getCategoryName(product.category_id),
                },
                {
                  header: 'Unit',
                  render: (product) =>
                    product.unit_of_measure,
                },
                {
                  header: 'Reorder Level',
                  render: (product) =>
                    product.reorder_level,
                  mono: true,
                },
                {
                  header: 'Status',
                  render: (product) =>
                    product.status === 'active'
                      ? 'Active'
                      : 'Archived',
                },
                {
                  header: 'Actions',
                  render: (product) => (
                    <div className="product-row-actions">
                      <Link
                        to={`/products/${encodeURIComponent(
                          product.product_id,
                        )}`}
                        className="btn btn-primary btn-sm"
                      >
                        View Details
                      </Link>

                      {canEditProduct && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() =>
                            setSelectedProduct({
                              ...product,
                              barcode: product.barcode ?? null,
                            })
                          }
                        >
                          Edit
                        </button>
                      )}
                    </div>
                  ),
                },
              ]}
              rows={products}
              keyField={(product) =>
                product.product_id
              }
            />

            {products.length === 0 && (
              <p
                className="table-empty"
                role="status"
              >
                No products match your search
                or selected filters.
              </p>
            )}

            <p className="table-note">
              Showing {firstItem}–{lastItem} of {total}
            </p>

            <Pagination
              page={page}
              totalPages={totalPages}
              onChange={setPage}
            />
          </>
        ) : null}

        {canEditProduct && selectedProduct && (
          <EditProductModal
            key={selectedProduct.product_id}
            product={selectedProduct}
            categories={categories}
            categoriesLoading={categoriesLoading}
            categoriesError={categoriesError}
            onClose={() => setSelectedProduct(null)}
            onSaved={() => {
              setSelectedProduct(null);
              setRefreshKey((current) => current + 1);
            }}
          />
        )}
      </div>
    </AppLayout>
  );
}

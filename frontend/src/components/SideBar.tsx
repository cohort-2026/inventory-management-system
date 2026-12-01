
import { useEffect, useMemo, useRef, useState } from "react";
import JsBarcode from "jsbarcode";
import AppLayout from "../components/AppLayout";
import PageHeader from "../components/PageHeader";

const API_BASE_URL = `${
  import.meta.env.VITE_API_URL ?? "http://localhost:5000"
}/api`;

const PAGE_SIZE = 100;

type Product = {
  product_id: string;
  name: string;
  sku: string;
  barcode: string | null;
  status?: string;
};

type ProductsResponse = {
  items?: Product[];
  total?: number;
  page?: number;
  pageSize?: number;
};

type SelectedProduct = {
  product: Product;
  copies: number;
};

function BarcodeImage({ value }: { value: string }) {
  const barcodeRef = useRef<SVGSVGElement | null>(null);
  const [barcodeError, setBarcodeError] = useState("");

  useEffect(() => {
    if (!barcodeRef.current) return;

    try {
      JsBarcode(barcodeRef.current, value, {
        format: "CODE128",
        lineColor: "#000000",
        width: 1.5,
        height: 42,
        displayValue: true,
        fontSize: 11,
        margin: 4,
      });

      setBarcodeError("");
    } catch {
      setBarcodeError("Unable to generate barcode");
    }
  }, [value]);

  return (
    <div className="shelf-barcode">
      {barcodeError ? (
        <span>{barcodeError}</span>
      ) : (
        <svg ref={barcodeRef} aria-label={`Barcode ${value}`} />
      )}
    </div>
  );
}

export default function ShelfLabels() {
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedProducts, setSelectedProducts] = useState<
    Record<string, SelectedProduct>
  >({});
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    const controller = new AbortController();

    const loadProducts = async () => {
      setLoading(true);
      setError("");

      try {
        const firstResponse = await fetch(
          `${API_BASE_URL}/products?page=1&pageSize=${PAGE_SIZE}&status=active`,
          {
            method: "GET",
            credentials: "include",
            cache: "no-store",
            signal: controller.signal,
            headers: { Accept: "application/json" },
          }
        );

        if (!firstResponse.ok) {
          throw new Error("Unable to load products.");
        }

        const firstPage: ProductsResponse = await firstResponse.json();
        const allProducts = [...(firstPage.items ?? [])];
        const total = firstPage.total ?? allProducts.length;
        const totalPages = Math.ceil(total / PAGE_SIZE);

        for (let page = 2; page <= totalPages; page += 1) {
          const response = await fetch(
            `${API_BASE_URL}/products?page=${page}&pageSize=${PAGE_SIZE}&status=active`,
            {
              method: "GET",
              credentials: "include",
              cache: "no-store",
              signal: controller.signal,
              headers: { Accept: "application/json" },
            }
          );

          if (!response.ok) {
            throw new Error(`Unable to load products page ${page}.`);
          }

          const pageData: ProductsResponse = await response.json();
          allProducts.push(...(pageData.items ?? []));
        }

        if (!controller.signal.aborted) {
          setProducts(allProducts);
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;

        setError(
          err instanceof Error ? err.message : "Unable to load products."
        );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    loadProducts();

    return () => controller.abort();
  }, []);

  const productsWithBarcodes = useMemo(
    () => products.filter((product) => product.barcode?.trim()),
    [products]
  );

  const productsWithoutBarcodes = products.length - productsWithBarcodes.length;

  const filteredProducts = useMemo(() => {
    const term = search.trim().toLowerCase();

    if (!term) return productsWithBarcodes;

    return productsWithBarcodes.filter(
      (product) =>
        product.name.toLowerCase().includes(term) ||
        product.sku.toLowerCase().includes(term) ||
        product.barcode?.toLowerCase().includes(term)
    );
  }, [productsWithBarcodes, search]);

  const selectedList = Object.values(selectedProducts);

  const totalLabels = selectedList.reduce(
    (total, item) => total + item.copies,
    0
  );

  const updateSelection = (product: Product, checked: boolean) => {
    setSelectedProducts((current) => {
      const updated = { ...current };

      if (checked) {
        updated[product.product_id] = {
          product,
          copies: 1,
        };
      } else {
        delete updated[product.product_id];
      }

      return updated;
    });
  };

  const updateCopies = (productId: string, copies: number) => {
    const safeCopies = Math.min(100, Math.max(1, copies || 1));

    setSelectedProducts((current) => ({
      ...current,
      [productId]: {
        ...current[productId],
        copies: safeCopies,
      },
    }));
  };

  const handlePrint = () => {
    if (selectedList.length === 0) {
      setError("Select at least one product before printing.");
      return;
    }

    setError("");
    setPrinting(true);

    window.setTimeout(() => {
      window.print();
      setPrinting(false);
    }, 300);
  };

  const labelsToPrint = selectedList.flatMap((item) =>
    Array.from({ length: item.copies }, (_, index) => ({
      product: item.product,
      copy: index + 1,
    }))
  );

  return (
    <AppLayout>
      <style>
        {`
          .shelf-labels-page {
            display: flex;
            flex-direction: column;
            gap: 20px;
          }

          .shelf-labels-toolbar {
            display: flex;
            flex-wrap: wrap;
            gap: 12px;
            align-items: center;
            justify-content: space-between;
          }

          .shelf-labels-search {
            flex: 1;
            min-width: 220px;
            max-width: 420px;
            padding: 10px 12px;
            border: 1px solid #d1d5db;
            border-radius: 6px;
            font-size: 14px;
          }

          .shelf-labels-button {
            border: 0;
            border-radius: 6px;
            padding: 10px 16px;
            background: #1e3a8a;
            color: white;
            font-weight: 600;
            cursor: pointer;
          }

          .shelf-labels-button:disabled {
            opacity: 0.5;
            cursor: not-allowed;
          }

          .shelf-labels-table-wrapper {
            overflow-x: auto;
            background: white;
            border: 1px solid #e5e7eb;
            border-radius: 8px;
          }

          .shelf-labels-table {
            width: 100%;
            border-collapse: collapse;
            text-align: left;
          }

          .shelf-labels-table th,
          .shelf-labels-table td {
            padding: 12px;
            border-bottom: 1px solid #e5e7eb;
            font-size: 14px;
          }

          .shelf-labels-table th {
            background: #f9fafb;
            font-weight: 600;
          }

          .shelf-labels-table input[type="number"] {
            width: 75px;
            padding: 7px;
            border: 1px solid #d1d5db;
            border-radius: 5px;
          }

          .shelf-labels-notice {
            padding: 12px;
            background: #eff6ff;
            border-radius: 6px;
            color: #1e40af;
            font-size: 14px;
          }

          .shelf-labels-error {
            padding: 12px;
            background: #fef2f2;
            border-radius: 6px;
            color: #b91c1c;
          }

          .shelf-label-print-area {
            display: none;
          }

          .shelf-label-grid {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 5mm;
          }

          .shelf-label {
            min-height: 42mm;
            padding: 4mm;
            border: 1px solid #999;
            display: flex;
            flex-direction: column;
            justify-content: center;
            align-items: center;
            text-align: center;
            break-inside: avoid;
            page-break-inside: avoid;
            overflow: hidden;
          }

          .shelf-label-name {
            font-size: 12pt;
            font-weight: 700;
            overflow-wrap: anywhere;
            margin-bottom: 2mm;
          }

          .shelf-label-sku {
            font-size: 9pt;
            margin-bottom: 1mm;
          }

          .shelf-barcode svg {
            max-width: 100%;
            height: auto;
          }

          @page {
            size: A4;
            margin: 10mm;
          }

          @media print {
            body {
              background: white !important;
            }

            body * {
              visibility: hidden !important;
            }

            .shelf-label-print-area,
            .shelf-label-print-area * {
              visibility: visible !important;
            }

            .shelf-label-print-area {
              display: block !important;
              position: absolute;
              left: 0;
              top: 0;
              width: 100%;
            }

            .shelf-label-grid {
              display: grid;
              grid-template-columns: repeat(3, minmax(0, 1fr));
              gap: 5mm;
            }

            .shelf-label {
              border: 1px solid #777;
              min-height: 42mm;
            }
          }
        `}
      </style>

      <div className="shelf-labels-page">
        <PageHeader
          title="Shelf Labels"
          subtitle="Select products and print barcode shelf labels."
        />

        <div className="shelf-labels-notice">
          Select products with assigned barcodes. Choose how many labels you
          need for each product, then print on A4 paper.
        </div>

        {productsWithoutBarcodes > 0 && (
          <div className="shelf-labels-notice">
            {productsWithoutBarcodes} active product(s) do not have a barcode
            and cannot be selected for barcode labels.
          </div>
        )}

        {error && <div className="shelf-labels-error">{error}</div>}

        <div className="shelf-labels-toolbar">
          <input
            type="search"
            className="shelf-labels-search"
            placeholder="Search by product name, SKU or barcode..."
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search products"
          />

          <div>
            <strong>{totalLabels}</strong> label(s) selected
          </div>

          <button
            type="button"
            className="shelf-labels-button"
            onClick={handlePrint}
            disabled={loading || selectedList.length === 0 || printing}
          >
            {printing ? "Preparing..." : "Print A4 Labels"}
          </button>
        </div>

        <div className="shelf-labels-table-wrapper">
          {loading ? (
            <p style={{ padding: 16 }}>Loading products...</p>
          ) : filteredProducts.length === 0 ? (
            <p style={{ padding: 16 }}>
              No products with barcodes were found.
            </p>
          ) : (
            <table className="shelf-labels-table">
              <thead>
                <tr>
                  <th>Select</th>
                  <th>Product</th>
                  <th>SKU</th>
                  <th>Barcode</th>
                  <th>Copies</th>
                </tr>
              </thead>

              <tbody>
                {filteredProducts.map((product) => {
                  const selected =
                    selectedProducts[product.product_id] !== undefined;

                  return (
                    <tr key={product.product_id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={(event) =>
                            updateSelection(product, event.target.checked)
                          }
                          aria-label={`Select ${product.name}`}
                        />
                      </td>

                      <td>{product.name}</td>
                      <td>{product.sku}</td>
                      <td>{product.barcode}</td>

                      <td>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          value={
                            selectedProducts[product.product_id]?.copies ?? 1
                          }
                          disabled={!selected}
                          onChange={(event) =>
                            updateCopies(
                              product.product_id,
                              Number(event.target.value)
                            )
                          }
                          aria-label={`Number of labels for ${product.name}`}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="shelf-label-print-area">
          <div className="shelf-label-grid">
            {labelsToPrint.map(({ product, copy }, index) => (
              <div
                className="shelf-label"
                key={`${product.product_id}-${copy}-${index}`}
              >
                <div className="shelf-label-name">{product.name}</div>
                <div className="shelf-label-sku">SKU: {product.sku}</div>
                <BarcodeImage value={product.barcode ?? ""} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </AppLayout>
  );
}

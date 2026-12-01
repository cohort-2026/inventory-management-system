import { useEffect, useMemo, useRef, useState } from "react";
import JsBarcode from "jsbarcode";
import AppLayout from "../components/AppLayout";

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
  error?: string;
};

type BarcodeSvgProps = {
  value: string;
};

function BarcodeSvg({ value }: BarcodeSvgProps) {
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    if (!svgRef.current || !value.trim()) {
      return;
    }

    try {
      JsBarcode(svgRef.current, value, {
        format: "CODE128",
        lineColor: "#000000",
        width: 1.5,
        height: 38,
        displayValue: true,
        fontSize: 11,
        margin: 3,
        textMargin: 2,
      });
    } catch (error) {
      console.error("Unable to generate barcode:", error);
      if (svgRef.current) {
        svgRef.current.innerHTML = "";
      }
    }
  }, [value]);

  return (
    <svg
      ref={svgRef}
      className="shelf-label-barcode"
      role="img"
      aria-label={`Barcode ${value}`}
    />
  );
}

export default function ShelfLabels() {
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedCopies, setSelectedCopies] = useState<
    Record<string, number>
  >({});
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();

    async function loadProducts() {
      setLoading(true);
      setError("");

      try {
        const allProducts: Product[] = [];
        let page = 1;
        let total = 0;

        do {
          const params = new URLSearchParams({
            page: String(page),
            pageSize: String(PAGE_SIZE),
            status: "active",
          });

          const response = await fetch(
            `${API_BASE_URL}/products?${params.toString()}`,
            {
              method: "GET",
              credentials: "include",
              cache: "no-store",
              signal: controller.signal,
              headers: {
                Accept: "application/json",
              },
            }
          );

          const data: ProductsResponse = await response.json();

          if (!response.ok) {
            throw new Error(
              data.error || "Unable to load products."
            );
          }

          const pageProducts = Array.isArray(data.items)
            ? data.items
            : [];

          allProducts.push(...pageProducts);
          total =
            typeof data.total === "number"
              ? data.total
              : allProducts.length;

          if (pageProducts.length === 0) {
            break;
          }

          page += 1;
        } while (allProducts.length < total);

        setProducts(allProducts);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }

        setError(
          err instanceof Error
            ? err.message
            : "Unable to load products."
        );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    loadProducts();

    return () => controller.abort();
  }, []);

  const productsWithBarcodes = useMemo(
    () =>
      products.filter(
        (product) =>
          typeof product.barcode === "string" &&
          product.barcode.trim().length > 0
      ),
    [products]
  );

  const productsWithoutBarcodes = products.length - productsWithBarcodes.length;

  const filteredProducts = useMemo(() => {
    const term = search.trim().toLowerCase();

    if (!term) {
      return products;
    }

    return products.filter((product) =>
      [
        product.name,
        product.sku,
        product.barcode ?? "",
      ].some((value) => value.toLowerCase().includes(term))
    );
  }, [products, search]);

  const selectedLabels = useMemo(
    () =>
      productsWithBarcodes.flatMap((product) => {
        const copies = selectedCopies[product.product_id] ?? 0;

        return Array.from({ length: copies }, (_, index) => ({
          product,
          copyNumber: index + 1,
        }));
      }),
    [productsWithBarcodes, selectedCopies]
  );

  const selectedProductCount = Object.values(selectedCopies).filter(
    (copies) => copies > 0
  ).length;

  function toggleProduct(product: Product, checked: boolean) {
    setSelectedCopies((current) => {
      const updated = { ...current };

      if (checked) {
        updated[product.product_id] = 1;
      } else {
        delete updated[product.product_id];
      }

      return updated;
    });
  }

  function updateCopies(productId: string, value: string) {
    const copies = Number(value);

    setSelectedCopies((current) => {
      if (!Number.isFinite(copies) || copies <= 0) {
        const updated = { ...current };
        delete updated[productId];
        return updated;
      }

      return {
        ...current,
        [productId]: Math.min(100, Math.max(1, Math.floor(copies))),
      };
    });
  }

  function selectAllVisible() {
    setSelectedCopies((current) => {
      const updated = { ...current };

      filteredProducts.forEach((product) => {
        if (product.barcode?.trim()) {
          updated[product.product_id] =
            updated[product.product_id] ?? 1;
        }
      });

      return updated;
    });
  }

  function clearSelection() {
    setSelectedCopies({});
  }

  function printLabels() {
    if (selectedLabels.length === 0) {
      return;
    }

    window.print();
  }

  return (
    <AppLayout>
      <main className="shelf-labels-page">
        <style>{`
          .shelf-labels-page {
            padding: 24px;
            color: #172033;
          }

          .shelf-labels-header {
            display: flex;
            justify-content: space-between;
            align-items: flex-start;
            gap: 16px;
            flex-wrap: wrap;
            margin-bottom: 22px;
          }

          .shelf-labels-header h1 {
            margin: 0 0 6px;
            font-size: 26px;
          }

          .shelf-labels-header p {
            margin: 0;
            color: #64748b;
          }

          .shelf-labels-actions {
            display: flex;
            gap: 10px;
            flex-wrap: wrap;
          }

          .shelf-labels-button {
            border: 1px solid #cbd5e1;
            border-radius: 7px;
            padding: 9px 14px;
            background: white;
            color: #172033;
            font-weight: 600;
            cursor: pointer;
          }

          .shelf-labels-button.primary {
            background: #1e293b;
            color: white;
            border-color: #1e293b;
          }

          .shelf-labels-button:disabled {
            opacity: 0.5;
            cursor: not-allowed;
          }

          .shelf-labels-summary {
            display: flex;
            gap: 18px;
            flex-wrap: wrap;
            margin: 16px 0;
            color: #475569;
            font-size: 14px;
          }

          .shelf-labels-warning,
          .shelf-labels-error {
            padding: 12px 14px;
            border-radius: 7px;
            margin: 12px 0;
            font-size: 14px;
          }

          .shelf-labels-warning {
            background: #fff7ed;
            color: #9a3412;
          }

          .shelf-labels-error {
            background: #fef2f2;
            color: #b91c1c;
          }

          .shelf-labels-search {
            width: 100%;
            max-width: 440px;
            padding: 10px 12px;
            border: 1px solid #cbd5e1;
            border-radius: 7px;
            margin: 8px 0 14px;
            font: inherit;
          }

          .shelf-labels-table-wrap {
            overflow-x: auto;
            background: white;
            border: 1px solid #e2e8f0;
            border-radius: 9px;
          }

          .shelf-labels-table {
            width: 100%;
            border-collapse: collapse;
            text-align: left;
            font-size: 14px;
          }

          .shelf-labels-table th,
          .shelf-labels-table td {
            padding: 12px 14px;
            border-bottom: 1px solid #e2e8f0;
          }

          .shelf-labels-table th {
            background: #f8fafc;
            color: #475569;
            font-weight: 700;
          }

          .shelf-labels-table tr:last-child td {
            border-bottom: 0;
          }

          .shelf-labels-table input[type="number"] {
            width: 68px;
            padding: 6px;
            border: 1px solid #cbd5e1;
            border-radius: 5px;
          }

          .shelf-labels-table input[type="checkbox"] {
            width: 16px;
            height: 16px;
          }

          .shelf-labels-preview {
            margin-top: 28px;
          }

          .shelf-labels-preview h2 {
            font-size: 19px;
            margin-bottom: 12px;
          }

          .shelf-label-grid {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 5mm;
          }

          .shelf-label {
            min-width: 0;
            min-height: 42mm;
            padding: 4mm;
            border: 1px solid #cbd5e1;
            border-radius: 3px;
            display: flex;
            flex-direction: column;
            justify-content: space-between;
            align-items: center;
            text-align: center;
            break-inside: avoid;
            page-break-inside: avoid;
            background: white;
          }

          .shelf-label-name {
            width: 100%;
            font-size: 13px;
            line-height: 1.25;
            font-weight: 700;
            overflow-wrap: anywhere;
          }

          .shelf-label-sku {
            font-size: 10px;
            color: #475569;
            margin-top: 3px;
          }

          .shelf-label-barcode {
            display: block;
            width: 100%;
            max-width: 100%;
            height: auto;
            max-height: 18mm;
          }

          .shelf-label-empty {
            padding: 20px;
            color: #64748b;
            border: 1px dashed #cbd5e1;
            border-radius: 8px;
            background: white;
          }

          @media (max-width: 760px) {
            .shelf-labels-page {
              padding: 14px;
            }

            .shelf-label-grid {
              grid-template-columns: repeat(2, minmax(0, 1fr));
            }
          }

          @media print {
            @page {
              size: A4;
              margin: 10mm;
            }

            body {
              background: white !important;
              margin: 0 !important;
              padding: 0 !important;
            }

            .no-print,
            .app-sidebar,
            .app-header,
            nav {
              display: none !important;
            }

            .shelf-labels-page {
              padding: 0 !important;
              margin: 0 !important;
            }

            .shelf-labels-preview {
              margin: 0 !important;
            }

            .shelf-labels-preview h2 {
              display: none !important;
            }

            .shelf-label-grid {
              grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
              gap: 5mm !important;
            }

            .shelf-label {
              min-height: 42mm;
              border: 1px solid #777 !important;
              border-radius: 0 !important;
              color: #000 !important;
              background: #fff !important;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
            }

            .shelf-label-barcode {
              max-height: 18mm;
            }
          }
        `}</style>

        <section className="shelf-labels-header no-print">
          <div>
            <h1>Shelf Labels</h1>
            <p>Select products and print barcode labels on A4 paper.</p>
          </div>

          <div className="shelf-labels-actions">
            <button
              type="button"
              className="shelf-labels-button"
              onClick={clearSelection}
              disabled={selectedLabels.length === 0}
            >
              Clear selection
            </button>

            <button
              type="button"
              className="shelf-labels-button primary"
              onClick={printLabels}
              disabled={selectedLabels.length === 0}
            >
              Print labels ({selectedLabels.length})
            </button>
          </div>
        </section>

        <section className="no-print">
          <div className="shelf-labels-summary">
            <span>Active products: {products.length}</span>
            <span>With barcodes: {productsWithBarcodes.length}</span>
            <span>Selected products: {selectedProductCount}</span>
            <span>Labels to print: {selectedLabels.length}</span>
          </div>

          {productsWithoutBarcodes > 0 && (
            <div className="shelf-labels-warning">
              {productsWithoutBarcodes} active product(s) do not have a
              barcode yet. Add barcodes through the product create or edit
              screen before printing labels for them.
            </div>
          )}

          {error && (
            <div className="shelf-labels-error" role="alert">
              {error}
            </div>
          )}

          <input
            type="search"
            className="shelf-labels-search"
            placeholder="Search by product name, SKU or barcode..."
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />

          <div className="shelf-labels-actions">
            <button
              type="button"
              className="shelf-labels-button"
              onClick={selectAllVisible}
              disabled={loading || filteredProducts.length === 0}
            >
              Select all visible with barcodes
            </button>
          </div>

          <div className="shelf-labels-table-wrap">
            {loading ? (
              <p style={{ padding: "18px" }}>Loading products...</p>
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
                    const hasBarcode = Boolean(product.barcode?.trim());
                    const copies =
                      selectedCopies[product.product_id] ?? 0;

                    return (
                      <tr key={product.product_id}>
                        <td>
                          <input
                            type="checkbox"
                            checked={copies > 0}
                            disabled={!hasBarcode}
                            onChange={(event) =>
                              toggleProduct(product, event.target.checked)
                            }
                            aria-label={`Select ${product.name}`}
                          />
                        </td>

                        <td>{product.name}</td>
                        <td>{product.sku}</td>
                        <td>{product.barcode || "No barcode assigned"}</td>

                        <td>
                          <input
                            type="number"
                            min="1"
                            max="100"
                            value={copies || ""}
                            disabled={!hasBarcode || copies === 0}
                            onChange={(event) =>
                              updateCopies(
                                product.product_id,
                                event.target.value
                              )
                            }
                            aria-label={`Number of labels for ${product.name}`}
                          />
                        </td>
                      </tr>
                    );
                  })}

                  {filteredProducts.length === 0 && (
                    <tr>
                      <td colSpan={5}>
                        No matching products found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        </section>

        <section className="shelf-labels-preview">
          <h2 className="no-print">Print preview</h2>

          {selectedLabels.length === 0 ? (
            <div className="shelf-label-empty no-print">
              Select at least one product with a barcode to preview its
              shelf label.
            </div>
          ) : (
            <div className="shelf-label-grid">
              {selectedLabels.map(({ product, copyNumber }) => (
                <article
                  className="shelf-label"
                  key={`${product.product_id}-${copyNumber}`}
                >
                  <div>
                    <div className="shelf-label-name">
                      {product.name}
                    </div>
                    <div className="shelf-label-sku">
                      SKU: {product.sku}
                    </div>
                  </div>

                  <BarcodeSvg value={product.barcode ?? ""} />
                </article>
              ))}
            </div>
          )}
        </section>
      </main>
    </AppLayout>
  );
}
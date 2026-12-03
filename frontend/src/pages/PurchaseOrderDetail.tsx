
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  FileText,
  PackagePlus,
  Printer,
  Send,
  ShieldAlert,
  RefreshCw,
} from 'lucide-react';
import AppLayout from '../components/AppLayout';
import { useAuth } from '../utils/AuthContext';
import QtyInput, {
  emptyQtyInputValue,
  type QtyInputValue,
} from '../components/QtyInput';
import { listProducts, type Product } from '../services/receivingApi';
import {
  getPO,
  savePOLines,
  sendPO,
  closePO,
  cancelPO,
  listPOReceipts,
  createPOReceipt,
  type PODetail,
  type ReceiptSummary,
} from '../services/purchaseOrdersApi';
import {
  getProductSuppliers,
  type SupplierProduct,
} from '../services/supplierProductsApi';

const PRICE = /^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/;

function databaseWholeBigInt(value: string): bigint {
  const match = /^(\d+)(?:\.0+)?$/.exec(value);

  if (!match?.[1]) {
    throw new Error(`Invalid whole-number quantity: ${value}`);
  }

  return BigInt(match[1]);
}

type EditLine = {
  key: number;
  product_id: string;
  quantity: QtyInputValue;
  unit_price_zar: string;
};

let nextKey = 0;

const blank = (): EditLine => ({
  key: ++nextKey,
  product_id: '',
  quantity: emptyQtyInputValue(),
  unit_price_zar: '',
});

function originalLines(data: PODetail): EditLine[] {
  return data.lines.map(line => ({
    key: ++nextKey,
    product_id: line.product_id,
    unit_price_zar: line.unit_price_zar ?? '',
    quantity: {
      packId: line.selected_pack_id,
      packQuantity: line.selected_pack_id
        ? line.pack_quantity_snapshot ?? '0'
        : line.ordered_base_quantity,
      looseQuantity: line.selected_pack_id
        ? line.loose_quantity_snapshot ?? '0'
        : '0',
      baseQuantity: line.ordered_base_quantity,
      valid: true,
    },
  }));
}

function displayMoney(value: string | null): string {
  if (value === null) {
    return '—';
  }

  const amount = Number(value);

  return Number.isFinite(amount)
    ? `R ${amount.toLocaleString('en-ZA', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
      })}`
    : value;
}

function originalComparable(data: PODetail): string {
  return JSON.stringify(
    data.lines.map(line => [
      line.product_id,
      line.selected_pack_id,
      line.selected_pack_id
        ? line.pack_quantity_snapshot ?? '0'
        : line.ordered_base_quantity,
      line.selected_pack_id
        ? line.loose_quantity_snapshot ?? '0'
        : '0',
      line.unit_price_zar ?? '',
    ]),
  );
}

export default function PurchaseOrderDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();

  const canEdit =
    user?.roleName === 'Manager' ||
    user?.roleName === 'Inventory Staff';

  const manager = user?.roleName === 'Manager';

  const [data, setData] = useState<PODetail | null>(null);
  const [receipts, setReceipts] = useState<ReceiptSummary[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [lines, setLines] = useState<EditLine[]>([]);

  const [supplierMappings, setSupplierMappings] = useState<
    Record<string, SupplierProduct | null>
  >({});

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [success, setSuccess] = useState('');

  const [reason, setReason] = useState('');
  const [deliveryNote, setDeliveryNote] = useState('');
  const [deliveryNotes, setDeliveryNotes] = useState('');

  const load = useCallback(async () => {
    if (!id) {
      return;
    }

    setLoading(true);

    try {
      const [purchaseOrder, receiptResult, productResult] =
        await Promise.all([
          getPO(id),
          listPOReceipts(id),
          listProducts(),
        ]);

      setData(purchaseOrder);
      setReceipts(receiptResult.items);
      setLines(originalLines(purchaseOrder));
      setProducts(productResult);
      setSupplierMappings({});
      setError('');
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : 'Unable to load purchase order.',
      );
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
     let active = true;

     void Promise.resolve().then(() => {
         if (active) {
              void load();
            }
        });

     return () => {
         active = false;
        };
    }, [load]);

  const editable =
    canEdit && data?.purchase_order.status === 'DRAFT';

  const invalid =
    lines.length === 0 ||
    lines.some(
      line =>
        !line.product_id ||
        !line.quantity.valid ||
        !line.quantity.baseQuantity ||
        line.quantity.baseQuantity === '0' ||
        (
          line.unit_price_zar !== '' &&
          !PRICE.test(line.unit_price_zar)
        ),
    ) ||
    new Set(lines.map(line => line.product_id)).size !== lines.length;

  const initial = useMemo(
    () => (data ? originalComparable(data) : ''),
    [data],
  );

  const changed =
    JSON.stringify(
      lines.map(line => [
        line.product_id,
        line.quantity.packId,
        line.quantity.packQuantity,
        line.quantity.looseQuantity,
        line.unit_price_zar,
      ]),
    ) !== initial;

  function edit(index: number, patch: Partial<EditLine>) {
    setLines(current =>
      current.map((line, lineIndex) =>
        lineIndex === index
          ? { ...line, ...patch }
          : line,
      ),
    );

    setActionError('');
    setSuccess('');
  }

  async function selectProduct(index: number, productId: string) {
    const selectedLine = lines[index];

    if (!selectedLine) {
      return;
    }

    const lineKey = selectedLine.key;

    edit(index, {
      product_id: productId,
      quantity: emptyQtyInputValue(),
      unit_price_zar: '',
    });

    if (!productId || !data) {
      return;
    }

    try {
      const mappings = await getProductSuppliers(productId);

      const mapping =
        mappings.find(
          item =>
            item.supplier_id ===
            data.purchase_order.supplier_id,
        ) ?? null;

      setSupplierMappings(current => ({
        ...current,
        [productId]: mapping,
      }));

      // Only apply the returned price if this line still refers
      // to the product whose mapping was just loaded.
      setLines(current =>
        current.map(line =>
          line.key === lineKey &&
          line.product_id === productId &&
          line.unit_price_zar === ''
            ? {
                ...line,
                unit_price_zar:
                  mapping?.last_price == null
                    ? ''
                    : String(mapping.last_price),
              }
            : line,
        ),
      );
    } catch (e) {
      setActionError(
        e instanceof Error
          ? e.message
          : 'Unable to load supplier product details.',
      );
    }
  }

  async function act(
    fn: () => Promise<unknown>,
    message: string,
  ) {
    if (busy) {
      return;
    }

    setBusy(true);
    setActionError('');
    setSuccess('');

    try {
      await fn();
      await load();
      setSuccess(message);
    } catch (e) {
      setActionError(
        e instanceof Error ? e.message : 'Request failed.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!id || !editable || invalid) {
      return;
    }

    await act(
      () =>
        savePOLines(
          id,
          lines.map(line => ({
            product_id: line.product_id,
            quantity: {
              pack_id: line.quantity.packId,
              pack_quantity: line.quantity.packQuantity,
              loose_quantity: line.quantity.looseQuantity,
            },
            unit_price_zar:
              line.unit_price_zar.trim() || null,
          })),
        ),
      'Draft order lines saved.',
    );
  }

  async function changeStatus(
    mode: 'send' | 'close' | 'cancel',
  ) {
    if (!id || !manager) {
      return;
    }

    const po = data?.purchase_order;

    if (!po) {
      return;
    }

    if (
      mode === 'send' &&
      (
        po.status !== 'DRAFT' ||
        changed ||
        data.lines.length === 0
      )
    ) {
      return;
    }

    const prompt =
      mode === 'send'
        ? 'Issue this PO? Line quantities will become immutable. No email is sent automatically.'
        : mode === 'close'
          ? 'Close outstanding stock without changing inventory?'
          : 'Cancel this PO?';

    if (!window.confirm(prompt)) {
      return;
    }

    await act(
      () =>
        mode === 'send'
          ? sendPO(id)
          : mode === 'close'
            ? closePO(id, reason)
            : cancelPO(id, reason),
      mode === 'send'
        ? 'PO issued; supplier email remains pending manual delivery.'
        : mode === 'close'
          ? 'Purchase order closed short.'
          : 'Purchase order cancelled.',
    );

    setReason('');
  }

  async function makeReceipt(event: FormEvent) {
    event.preventDefault();

    if (
      !id ||
      !canEdit ||
      !deliveryNote.trim() ||
      busy
    ) {
      return;
    }

    setBusy(true);
    setActionError('');

    try {
      const result = await createPOReceipt(
        id,
        deliveryNote,
        deliveryNotes,
      );

      navigate(`/receiving/${result.receipt.receipt_id}`);
    } catch (e) {
      setActionError(
        e instanceof Error
          ? e.message
          : 'Unable to create linked GRN.',
      );
    } finally {
      setBusy(false);
    }
  }

  const status = data?.purchase_order.status;

  const receiving =
    status === 'SENT' || status === 'PARTIAL';

  const outstanding =
    data?.lines.reduce(
      (total, line) =>
        total +
        databaseWholeBigInt(line.outstanding_base_quantity),
      0n,
    ) ?? 0n;

  return (
    <AppLayout>
      <main className="po-workspace">
        <div className="po-no-print">
          <Link to="/purchase-orders" className="po-link">
            ← Purchase orders
          </Link>
        </div>

        {loading ? (
          <p role="status" className="po-state">
            Loading purchase order…
          </p>
        ) : error ? (
          <div className="po-state" role="alert">
            <p>{error}</p>
            <button
              className="btn btn-secondary"
              onClick={() => void load()}
            >
              Retry
            </button>
          </div>
        ) : data ? (
          <>
            <header className="po-header">
              <div>
                <p className="po-eyebrow">PURCHASE ORDER</p>
                <h1>{data.purchase_order.po_no}</h1>
                <p>
                  {data.purchase_order.supplier_name}
                  {' · '}
                  {data.purchase_order.location_name}
                </p>
              </div>

              <div className="po-header-actions">
                <span
                  className={`po-status po-status--${status?.toLowerCase()}`}
                >
                  {status}
                </span>

                <button
                  className="btn btn-secondary po-no-print"
                  onClick={() => window.print()}
                >
                  <Printer size={16} />
                  Print summary
                </button>

                <button
                  className="btn btn-secondary po-no-print"
                  disabled={loading || busy}
                  onClick={() => void load()}
                >
                  <RefreshCw size={15} />
                  Refresh
                </button>
              </div>
            </header>

            <section className="po-panel po-summary">
              <div>
                <span>Supplier</span>
                <strong>
                  {data.purchase_order.supplier_name}
                </strong>
              </div>

              <div>
                <span>Destination</span>
                <strong>
                  {data.purchase_order.location_name}
                </strong>
              </div>

              <div>
                <span>Created</span>
                <strong>
                  {new Date(
                    data.purchase_order.created_at,
                  ).toLocaleString()}
                </strong>
              </div>

              <div>
                <span>Outstanding</span>
                <strong>
                  {outstanding.toString()} base units
                </strong>
              </div>

              <div>
                <span>Supplier email</span>
                <strong>
                  {data.purchase_order.email_status ?? 'Not issued'}
                </strong>
              </div>

              <div>
                <span>Recipient</span>
                <strong>
                  {data.purchase_order.email_recipient ?? '—'}
                </strong>
              </div>
            </section>

            {status === 'SENT' && (
              <p className="po-warning po-no-print">
                <ShieldAlert size={17} />
                PO issued in the application. Email has not been
                automatically delivered to the supplier.
              </p>
            )}

            <section className="po-panel">
              <div className="po-panel-header">
                <PackagePlus size={18} />
                <h2>Order lines</h2>
                <span className="po-muted">
                  Base quantities are authoritative
                </span>
              </div>

              {editable ? (
                <div className="po-edit-lines">
                  {lines.map((line, index) => {
                    const product = products.find(
                      item =>
                        item.product_id === line.product_id,
                    );

                    const mapping =
                      supplierMappings[line.product_id];

                    const savedSourcing = data.lines.find(
                      saved => saved.product_id === line.product_id,
                    );

                    const supplierSku =
                      mapping?.supplier_sku ??
                      savedSourcing?.supplier_sku_snapshot ??
                      null;

                    const supplierPackQty =
                      mapping?.pack_qty ??
                      savedSourcing?.supplier_pack_qty_snapshot ??
                      null;

                    const supplierLeadTime =
                      mapping?.lead_time_days ??
                      savedSourcing?.supplier_lead_time_days_snapshot ??
                      null;

                    const supplierLastPrice =
                      mapping?.last_price ??
                      savedSourcing?.supplier_last_price_snapshot ??
                      null;

                    const hasSavedSourcing =
                      savedSourcing !== undefined &&
                      (
                        savedSourcing.supplier_sku_snapshot !== null ||
                        savedSourcing.supplier_pack_qty_snapshot !== null ||
                        savedSourcing.supplier_lead_time_days_snapshot !== null ||
                        savedSourcing.supplier_last_price_snapshot !== null
                      );

                    return (
                      <article
                        className="po-line-edit"
                        key={line.key}
                      >
                        <div className="po-line-heading">
                          <strong>Line {index + 1}</strong>

                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={busy}
                            onClick={() =>
                              setLines(current =>
                                current.filter(
                                  item => item.key !== line.key,
                                ),
                              )
                            }
                          >
                            Remove
                          </button>
                        </div>

                        <label className="field">
                          <span className="field-label">
                            Product
                          </span>

                          <select
                            className="field-select"
                            value={line.product_id}
                            disabled={busy}
                            onChange={event =>
                              void selectProduct(
                                index,
                                event.target.value,
                              )
                            }
                          >
                            <option value="">
                              Choose a product
                            </option>

                            {products
                              .filter(
                                item => item.status !== 'inactive',
                              )
                              .map(item => (
                                <option
                                  key={item.product_id}
                                  value={item.product_id}
                                >
                                  {item.name} ({item.sku})
                                </option>
                              ))}
                          </select>
                        </label>

                        {(mapping || hasSavedSourcing) && (
                          <div className="po-muted">
                            <strong>Supplier sourcing:</strong>
                            {' SKU: '}
                            {supplierSku ?? 'Not set'}
                            {' · Supplier pack quantity: '}
                            {supplierPackQty ?? 'Not set'}
                            {' · Lead time: '}
                            {supplierLeadTime == null
                              ? 'Not set'
                              : `${supplierLeadTime} days`}
                            {' · Catalogue last price: '}
                            {displayMoney(
                              supplierLastPrice == null
                                ? null
                                : String(supplierLastPrice),
                            )}
                          </div>
                        )}

                        <QtyInput
                          productId={line.product_id}
                          unitOfMeasure={
                            product?.unit_of_measure ?? 'units'
                          }
                          label="Ordered quantity"
                          value={line.quantity}
                          allowZero={false}
                          disabled={busy}
                          onChange={value =>
                            edit(index, { quantity: value })
                          }
                        />

                        <label className="field">
                          <span className="field-label">
                            Price per base unit in ZAR (optional)
                          </span>

                          <input
                            className="field-input"
                            inputMode="decimal"
                            value={line.unit_price_zar}
                            disabled={busy}
                            onChange={event =>
                              edit(index, {
                                unit_price_zar: event.target.value,
                              })
                            }
                            placeholder="e.g. 12.5000"
                          />
                        </label>
                      </article>
                    );
                  })}

                  <div className="po-actions po-no-print">
                    <button
                      className="btn btn-secondary"
                      disabled={busy || lines.length >= 100}
                      onClick={() =>
                        setLines(current => [
                          ...current,
                          blank(),
                        ])
                      }
                    >
                      Add product
                    </button>

                    <button
                      className="btn btn-primary"
                      disabled={busy || invalid || !changed}
                      onClick={() => void save()}
                    >
                      {busy ? 'Saving…' : 'Save draft lines'}
                    </button>
                  </div>

                  {changed && (
                    <p className="po-muted" role="status">
                      Save all draft changes before issuing the order.
                    </p>
                  )}
                </div>
              ) : (
                <div className="po-table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Product</th>
                        <th>Ordered (base)</th>
                        <th>Received</th>
                        <th>Outstanding</th>
                        <th>Ordered packs snapshot</th>
                        <th>Supplier SKU snapshot</th>
                        <th>Supplier pack quantity</th>
                        <th>Lead time snapshot</th>
                        <th>Catalogue last price</th>
                        <th>Unit price (ZAR)</th>
                        <th>Line total</th>
                      </tr>
                    </thead>

                    <tbody>
                      {data.lines.map(line => (
                        <tr key={line.purchase_order_line_id}>
                          <td>
                            {line.product_name}
                            <small className="po-small">
                              {line.sku}
                            </small>
                          </td>
                          <td>{line.ordered_base_quantity}</td>
                          <td>{line.received_base_quantity}</td>
                          <td>{line.outstanding_base_quantity}</td>
                          <td>
                            {line.selected_pack_id
                              ? `${line.pack_quantity_snapshot} × ${line.pack_factor_snapshot} + ${line.loose_quantity_snapshot}`
                              : 'Base units'}
                          </td>
                          <td>
                            {line.supplier_sku_snapshot ?? '—'}
                          </td>
                          <td>
                            {line.supplier_pack_qty_snapshot ?? '—'}
                          </td>
                          <td>
                            {line.supplier_lead_time_days_snapshot == null
                              ? '—'
                              : `${line.supplier_lead_time_days_snapshot} days`}
                          </td>
                          <td>
                            {displayMoney(
                              line.supplier_last_price_snapshot,
                            )}
                          </td>
                          <td>
                            {displayMoney(line.unit_price_zar)}
                          </td>
                          <td>
                            {displayMoney(line.line_total_zar)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {manager &&
              (status === 'DRAFT' || receiving) && (
                <section className="po-panel po-no-print">
                  <div className="po-panel-header">
                    <Send size={18} />
                    <h2>Manager actions</h2>
                  </div>

                  <div className="po-actions">
                    {status === 'DRAFT' && (
                      <button
                        className="btn btn-primary"
                        disabled={
                          busy ||
                          changed ||
                          data.lines.length === 0
                        }
                        onClick={() =>
                          void changeStatus('send')
                        }
                      >
                        Issue PO
                      </button>
                    )}

                    {(receiving || status === 'DRAFT') && (
                      <label className="field po-reason">
                        <span className="field-label">
                          Reason (required for close/cancel)
                        </span>

                        <input
                          className="field-input"
                          maxLength={2000}
                          value={reason}
                          disabled={busy}
                          onChange={event =>
                            setReason(event.target.value)
                          }
                        />
                      </label>
                    )}

                    {receiving && outstanding > 0n && (
                      <button
                        className="btn btn-secondary"
                        disabled={busy || !reason.trim()}
                        onClick={() =>
                          void changeStatus('close')
                        }
                      >
                        Close short
                      </button>
                    )}

                    {(status === 'DRAFT' || status === 'SENT') && (
                      <button
                        className="btn btn-secondary"
                        disabled={busy || !reason.trim()}
                        onClick={() =>
                          void changeStatus('cancel')
                        }
                      >
                        Cancel PO
                      </button>
                    )}
                  </div>
                </section>
              )}

            {receiving && canEdit && (
              <section className="po-panel po-no-print">
                <div className="po-panel-header">
                  <FileText size={18} />
                  <h2>Receive goods against this PO</h2>
                </div>

                <form
                  className="po-create-grid"
                  onSubmit={event => void makeReceipt(event)}
                >
                  <label className="field">
                    <span className="field-label">
                      Supplier delivery note (required)
                    </span>

                    <input
                      className="field-input"
                      required
                      maxLength={255}
                      value={deliveryNote}
                      onChange={event =>
                        setDeliveryNote(event.target.value)
                      }
                      placeholder="Supplier delivery reference"
                    />
                  </label>

                  <label className="field">
                    <span className="field-label">
                      Receiving notes (optional)
                    </span>

                    <input
                      className="field-input"
                      value={deliveryNotes}
                      maxLength={2000}
                      onChange={event =>
                        setDeliveryNotes(event.target.value)
                      }
                    />
                  </label>

                  <button
                    className="btn btn-primary"
                    disabled={busy || !deliveryNote.trim()}
                  >
                    Create linked GRN
                  </button>
                </form>
              </section>
            )}

            <section className="po-panel po-no-print">
              <div className="po-panel-header">
                <FileText size={18} />
                <h2>Linked goods receipts</h2>
                <span className="po-muted">
                  {receipts.length} document(s)
                </span>
              </div>

              {receipts.length === 0 ? (
                <p className="po-state">
                  No linked GRNs yet. Draft receipts do not reduce
                  on-order stock.
                </p>
              ) : (
                <div className="po-table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>GRN</th>
                        <th>Delivery note</th>
                        <th>Status</th>
                        <th>Created</th>
                        <th></th>
                      </tr>
                    </thead>

                    <tbody>
                      {receipts.map(receipt => (
                        <tr key={receipt.receipt_id}>
                          <td>{receipt.receipt_no}</td>
                          <td>{receipt.delivery_note}</td>
                          <td>{receipt.status.toUpperCase()}</td>
                          <td>
                            {new Date(
                              receipt.created_at,
                            ).toLocaleString()}
                          </td>
                          <td>
                            <Link
                              className="po-link"
                              to={`/receiving/${receipt.receipt_id}`}
                            >
                              View receipt
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {actionError && (
              <p
                role="alert"
                className="po-error po-no-print"
              >
                {actionError}
              </p>
            )}

            {success && (
              <p
                role="status"
                className="po-success po-no-print"
              >
                {success}
              </p>
            )}
          </>
        ) : (
          <p role="alert">Purchase order not found.</p>
        )}
      </main>
    </AppLayout>
  );
}

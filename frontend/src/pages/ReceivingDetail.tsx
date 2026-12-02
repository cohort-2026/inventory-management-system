import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import AppLayout from '../components/AppLayout';
import PageHeader from '../components/PageHeader';
import { useAuth } from '../utils/AuthContext';
import QtyInput, {
  emptyQtyInputValue,
  type QtyInputValue
} from '../components/QtyInput';
import {
  getReceipt,
  listProducts,
  saveLines,
  postReceipt,
  type Receipt,
  type ReceiptLine,
  type Product,
  type EditableLine
} from '../services/receivingApi';
import { getPO, type PODetail } from '../services/purchaseOrdersApi';

const WHOLE = /^(?:0|[1-9][0-9]*)$/;
const COST = /^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?$/;
// PostgreSQL NUMERIC may render whole quantities with trailing .0000.
const wholeDisplay = (value: string): string => /^\d+\.0+$/.test(value) ? value.split('.')[0] : value;

type DraftLine = Omit<
  EditableLine,
  'quantity' | 'expected_base_quantity'
> & {
  expected_base_quantity: string;
  quantity: QtyInputValue;
};

function newLine(): DraftLine {
  return {
    product_id: '',
    purchase_order_line_id: null,
    po_overreceipt_confirmed: false,
    po_overreceipt_note: '',
    expected_base_quantity: '0',
    quantity: emptyQtyInputValue(),
    unit_cost: '',
    short_delivery_note: ''
  };
}

function asDraft(line: ReceiptLine): DraftLine {
  const hasSnapshot = line.pack_factor_snapshot != null;
  const savedBase = wholeDisplay(line.base_units);
  // Older receipts remain readable. Their stored conversion is not rewritten
  // until someone explicitly saves a draft using the new integer-only UI.
  const quantity: QtyInputValue = hasSnapshot
    ? {
        packId: line.selected_pack_id ?? null,
        packQuantity: line.pack_quantity_snapshot ?? '0',
        looseQuantity: line.loose_quantity_snapshot ?? '0',
        baseQuantity: savedBase,
        valid: WHOLE.test(savedBase)
      }
    : {
        packId: null,
        packQuantity: savedBase,
        looseQuantity: '0',
        baseQuantity: savedBase,
        valid: WHOLE.test(savedBase)
      };
  const expected = line.units_per_pack === '1' || line.units_per_pack === '1.0000'
    ? String(line.expected_packs)
    : multiplyLegacyDecimal(line.expected_packs, line.units_per_pack);
  return {
    product_id: line.product_id,
    purchase_order_line_id: line.purchase_order_line_id ?? null,
    po_overreceipt_confirmed: line.po_overreceipt_confirmed ?? false,
    po_overreceipt_note: line.po_overreceipt_note ?? '',
    expected_base_quantity: wholeDisplay(expected),
    quantity,
    unit_cost: line.unit_cost ?? '',
    short_delivery_note: line.short_delivery_note ?? ''
  };
}

// Exact legacy decimal multiplication for display; no stock balances are rounded.
function multiplyLegacyDecimal(a: string, b: string): string {
  function parts(value: string): [bigint, number] {
    const [integer, decimal = ''] = value.split('.');
    return [BigInt((integer || '0') + decimal), decimal.length];
  }
  const [aInt, aScale] = parts(a);
  const [bInt, bScale] = parts(b);
  const scale = aScale + bScale;
  const abs = (aInt * bInt).toString().padStart(scale + 1, '0');
  if (scale === 0) return abs;
  const formatted = `${abs.slice(0, -scale)}.${abs.slice(-scale)}`;
  return formatted.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
}

function countIsShort(received: string | null, expected: string): boolean {
  return received !== null && WHOLE.test(received) && WHOLE.test(expected)
    && BigInt(received) < BigInt(expected);
}

export default function ReceivingDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const canWrite = user?.roleName === 'Manager' || user?.roleName === 'Inventory Staff';
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [purchaseOrder, setPurchaseOrder] = useState<PODetail | null>(null);
  const [stored, setStored] = useState<ReceiptLine[]>([]);
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');

  const reload = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const [result, productsResult] = await Promise.all([getReceipt(id), listProducts()]);
      setReceipt(result.receipt);
      setStored(result.lines);
      if (result.receipt.purchase_order_id) {
        const order = await getPO(result.receipt.purchase_order_id);
        setPurchaseOrder(order);
        if (result.receipt.status === 'draft' && result.lines.length === 0) {
          setLines(order.lines.filter(l => BigInt(l.outstanding_base_quantity) > 0n).map(l => ({
            product_id: l.product_id,
            purchase_order_line_id: l.purchase_order_line_id,
            po_overreceipt_confirmed: false,
            po_overreceipt_note: '',
            expected_base_quantity: l.outstanding_base_quantity,
            quantity: {packId: null,packQuantity: l.outstanding_base_quantity,looseQuantity:'0',baseQuantity:l.outstanding_base_quantity,valid:true},
            unit_cost: l.unit_price_zar ?? '',short_delivery_note:''
          })));
        } else setLines(result.lines.map(asDraft));
      } else { setPurchaseOrder(null);setLines(result.lines.map(asDraft)); }
      setProducts(productsResult);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load GRN.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { void reload(); }, [reload]);

  const editable = canWrite && receipt?.status === 'draft';
  const dirty = useMemo(
    () => JSON.stringify(lines) !== JSON.stringify(stored.map(asDraft)),
    [lines, stored]
  );
  const invalid = lines.some(line => {
    const received = line.quantity.baseQuantity;
    return !line.product_id || !WHOLE.test(line.expected_base_quantity)
      || line.expected_base_quantity.length > 14
      || !line.quantity.valid || received === null
      || !WHOLE.test(received) || received.length > 14
      || (line.unit_cost !== '' && !COST.test(line.unit_cost))
      || (!receipt?.purchase_order_id && countIsShort(received, line.expected_base_quantity) && !line.short_delivery_note.trim())
      || (line.po_overreceipt_confirmed === true && !line.po_overreceipt_note?.trim());
  });

  function edit(index: number, patch: Partial<DraftLine>) {
    setLines(current => current.map((line, i) => i === index ? { ...line, ...patch } : line));
    setNotice('');
    setActionError('');
  }

  async function save() {
    if (!editable || !id || busy || invalid || lines.length === 0) return;
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      await saveLines(id, lines.map(line => ({
        product_id: line.product_id,
        ...(receipt?.purchase_order_id ? {purchase_order_line_id:line.purchase_order_line_id,po_overreceipt_confirmed:line.po_overreceipt_confirmed??false,po_overreceipt_note:line.po_overreceipt_note??null} : {}),
        ...(!receipt?.purchase_order_id ? {expected_base_quantity:line.expected_base_quantity} : {}),
        quantity: {
          pack_id: line.quantity.packId,
          pack_quantity: line.quantity.packQuantity,
          loose_quantity: line.quantity.looseQuantity
        },
        unit_cost: line.unit_cost,
        short_delivery_note: line.short_delivery_note
      })));
      await reload();
      setNotice('Draft lines saved. Inventory remains unchanged until posting.');
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'Unable to save lines.');
    } finally {
      setBusy(false);
    }
  }

  async function post() {
    if (!editable || !id || busy || dirty || stored.length === 0) return;
    if (!window.confirm('Post this GRN? Stock will increase and the document will become read-only.')) return;
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      const result = await postReceipt(id);
      await reload();
      setNotice(`${result.receipt_no} posted with ${result.movements.length} receipt movements.`);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'Posting failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppLayout>
      <PageHeader
        title={receipt?.receipt_no ?? 'Goods-received note'}
        subtitle="Supplier delivery, whole-number quantities and stock movement references."
      />
      <p className="receiving-back-link"><Link to={receipt?.purchase_order_id ? `/purchase-orders/${receipt.purchase_order_id}` : "/receiving"}>← {receipt?.purchase_order_id ? "Back to purchase order" : "Back to receiving"}</Link></p>
      {loading ? (
        <p role="status">Loading GRN…</p>
      ) : error ? (
        <div role="alert" className="receiving-message">
          <p>{error}</p>
          <button type="button" className="btn btn-secondary" onClick={() => void reload()}>Retry</button>
        </div>
      ) : receipt ? (
        <>
          <section className="card receiving-detail-summary">
            <div className="card-header">
              <h2>Receipt information</h2>
              <span className={`receiving-status receiving-status-${receipt.status.toLowerCase()}`}>
                {receipt.status.toUpperCase()}
              </span>
            </div>
            <div className="card-body receiving-summary-grid">
              <div><span className="receiving-summary-label">Supplier</span><strong>{receipt.supplier_name}</strong></div>
              <div><span className="receiving-summary-label">Delivery note</span><strong>{receipt.delivery_note}</strong></div>
              <div><span className="receiving-summary-label">Destination</span><strong>{receipt.location_name}</strong></div>
              <div><span className="receiving-summary-label">Created</span><strong>{new Date(receipt.created_at).toLocaleString()}</strong></div>
              {receipt.posted_at && <div><span className="receiving-summary-label">Posted</span><strong>{new Date(receipt.posted_at).toLocaleString()}</strong></div>}
            </div>
          </section>
          <section className="receiving-lines-section">
            <div className="receiving-lines-heading">
              <div>
                <h2>Received products</h2>
                <p>{receipt.purchase_order_id ? "Quantities are prefilled from the PO outstanding balance. Edit the physical quantity received and save before posting. Any excess requires explicit confirmation and a reason." : "Enter expected base units, then received packs and optional loose base units. All new quantities must be whole numbers. Short deliveries require explanations."}</p>
              </div>
            </div>
            {receipt.status === 'draft' ? (
              <div className="f10-grn-lines">
                {lines.length === 0 && <p className="table-empty">No products in this GRN yet.</p>}
                {lines.map((line, index) => {
                  const product = products.find(item => item.product_id === line.product_id);
                  const received = line.quantity.baseQuantity;
                  const shortDelivery = countIsShort(received, line.expected_base_quantity);
                  return (
                    <section className="card f10-grn-line" key={index} aria-label={`Receipt line ${index + 1}`}>
                      <div className="f10-grn-line__header">
                        <h3>Line {index + 1}</h3>
                        {editable && <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setLines(current => current.filter((_, i) => i !== index))}>Remove</button>}
                      </div>
                      <div className="f10-grn-line__fields">
                        <div className="field">
                          <label className="field-label" htmlFor={`f10-grn-product-${index}`}>Product</label>
                          {receipt.purchase_order_id ? (
                            <strong>{product?.name ?? line.product_id} ({product?.sku ?? ''})</strong>
                          ) : editable ? (
                            <select id={`f10-grn-product-${index}`} className="field-select" value={line.product_id} disabled={busy} onChange={event => edit(index, { product_id: event.target.value, quantity: emptyQtyInputValue() })}>
                              <option value="">Select product</option>
                              {products.map(item => <option key={item.product_id} value={item.product_id}>{item.name} ({item.sku})</option>)}
                            </select>
                          ) : <strong>{product?.name ?? line.product_id}</strong>}
                        </div>
                        <div className="field">
                          <label className="field-label" htmlFor={`f10-grn-expected-${index}`}>Expected base units</label>
                          <input id={`f10-grn-expected-${index}`} className="field-input" inputMode="numeric" value={line.expected_base_quantity} disabled={!editable || busy || Boolean(receipt.purchase_order_id)} onChange={event => edit(index, { expected_base_quantity: event.target.value })} aria-invalid={!WHOLE.test(line.expected_base_quantity)} />
                        </div>
                        <div className="field">
                          <label className="field-label" htmlFor={`f10-grn-cost-${index}`}>Unit cost (optional)</label>
                          <input id={`f10-grn-cost-${index}`} className="field-input" inputMode="decimal" value={line.unit_cost} disabled={!editable || busy} onChange={event => edit(index, { unit_cost: event.target.value })} />
                        </div>
                      </div>
                      <QtyInput
                        productId={line.product_id}
                        unitOfMeasure={product?.unit_of_measure ?? 'base units'}
                        value={line.quantity}
                        onChange={value => edit(index, { quantity: value })}
                        label="Received quantity"
                        allowZero
                        disabled={!editable || busy}
                      />
                      <div className="field">
                        <label className="field-label" htmlFor={`f10-grn-note-${index}`}>Short-delivery explanation {shortDelivery ? '*' : '(optional)'}</label>
                        <input id={`f10-grn-note-${index}`} className="field-input" maxLength={2000} required={shortDelivery && !receipt.purchase_order_id} value={line.short_delivery_note} disabled={!editable || busy} onChange={event => edit(index, { short_delivery_note: event.target.value })} />
                      </div>
                      {receipt.purchase_order_id && <div className="po-overreceipt">
                        <label className="po-checkbox"><input type="checkbox" checked={line.po_overreceipt_confirmed??false} disabled={!editable||busy} onChange={e=>edit(index,{po_overreceipt_confirmed:e.target.checked})}/> Explicitly confirm acceptance of excess delivery if quantity exceeds the PO outstanding balance</label>
                        {line.po_overreceipt_confirmed&&<label className="field"><span className="field-label">Overreceipt explanation (required)</span><textarea className="field-textarea" maxLength={2000} required value={line.po_overreceipt_note??''} disabled={!editable||busy} onChange={e=>edit(index,{po_overreceipt_note:e.target.value})}/></label>}
                        <p className="field-hint">Outstanding on this PO line: {purchaseOrder?.lines.find(l=>l.purchase_order_line_id===line.purchase_order_line_id)?.outstanding_base_quantity??line.expected_base_quantity} base units. The server checks again when posting.</p>
                      </div>}
                    </section>
                  );
                })}
              </div>
            ) : (
              <div className="table-wrap">
                <table className="data-table receiving-detail-table">
                  <thead><tr><th>Product</th><th>Expected base units</th><th>Received base units</th><th>Pack snapshot</th><th>Unit cost</th><th>Shortfall note</th><th>Movement</th></tr></thead>
                  <tbody>
                    {stored.map(line => (
                      <tr key={line.line_id}>
                        <td>{line.product_name} ({line.sku})</td>
                        <td>{multiplyLegacyDecimal(line.expected_packs, line.units_per_pack)}</td>
                        <td>{line.base_units} {line.unit_of_measure ?? ''}</td>
                        <td>{line.pack_factor_snapshot != null ? `${line.pack_quantity_snapshot} × ${line.pack_factor_snapshot} + ${line.loose_quantity_snapshot}` : `Historical factor: ${line.units_per_pack}`}</td>
                        <td>{line.unit_cost ?? '—'}</td>
                        <td>{line.short_delivery_note || '—'}</td>
                        <td>{line.movement_id ? <Link to={`/movements?reference_id=${encodeURIComponent(receipt.receipt_id)}`}>{line.movement_no}</Link> : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          {editable && (
            <div className="page-actions receiving-detail-actions">
              <button className="btn btn-secondary" type="button" disabled={busy || Boolean(receipt.purchase_order_id)} onClick={() => setLines(current => [...current, newLine()])}>Add line</button>
              <button className="btn btn-secondary" type="button" disabled={busy || lines.length === 0 || !dirty || invalid} onClick={() => void save()}>{busy ? 'Working…' : 'Save draft lines'}</button>
              <button className="btn btn-primary" type="button" disabled={busy || dirty || stored.length === 0 || stored.every(line => /^0(?:\.0+)?$/.test(line.base_units))} onClick={() => void post()}>Review and Post GRN</button>
            </div>
          )}
          {dirty && editable && <p role="status" className="receiving-notice">Unsaved changes. Save the draft before posting.</p>}
          {invalid && editable && <p role="status" className="field-error">Check all products, whole-number quantities and required short-delivery notes.</p>}
          {actionError && <p role="alert" className="field-error">{actionError}</p>}
          {notice && <p role="status" className="receiving-notice">{notice}</p>}
          {receipt.status !== 'draft' && <p className="receiving-readonly-note">Posted GRNs are permanently read-only. Historical quantities are displayed without rounding.</p>}
        </>
      ) : <p role="alert">GRN not found.</p>}
    </AppLayout>
  );
}

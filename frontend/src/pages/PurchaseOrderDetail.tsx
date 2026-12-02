import {
    useCallback,
    useEffect,
    useMemo,
    useState,
    type FormEvent
} from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
    FileText,
    PackagePlus
    ,Printer,
    Send,
    ShieldAlert,
    RefreshCw
} from 'lucide-react';
import AppLayout from '../components/AppLayout';
import { useAuth } from '../utils/AuthContext';
import QtyInput,
{
    emptyQtyInputValue,
    type QtyInputValue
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
    type ReceiptSummary
} from '../services/purchaseOrdersApi';


const PRICE=/^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/;

function databaseWholeBigInt(value: string): bigint {
    const match = /^(\d+)(?:\.0+)?$/.exec(value);

    if (!match?.[1]) {
        throw new Error(`Invalid whole-number quantity: ${value}`);
    }

    return BigInt(match[1]);
}

type EditLine={key:number;product_id:string;quantity:QtyInputValue;unit_price_zar:string};
let nextKey=0;
const blank=():EditLine=>({key:++nextKey,product_id:'',quantity:emptyQtyInputValue(),unit_price_zar:''});
function originalLines(data:PODetail):EditLine[]{return data.lines.map(l=>({key:++nextKey,product_id:l.product_id,unit_price_zar:l.unit_price_zar??'',quantity:{packId:l.selected_pack_id,packQuantity:l.selected_pack_id?l.pack_quantity_snapshot??'0':l.ordered_base_quantity,looseQuantity:l.selected_pack_id?l.loose_quantity_snapshot??'0':'0',baseQuantity:l.ordered_base_quantity,valid:true}}));}
function displayMoney(value:string|null){if(value===null)return '—';const amount=Number(value);return Number.isFinite(amount)?`R ${amount.toLocaleString('en-ZA',{minimumFractionDigits:2,maximumFractionDigits:4})}`:value;}
export default function PurchaseOrderDetail(){
 const {id}=useParams();const navigate=useNavigate();const {user}=useAuth();const canEdit=user?.roleName==='Manager'||user?.roleName==='Inventory Staff';const manager=user?.roleName==='Manager';
 const [data,setData]=useState<PODetail|null>(null);const [receipts,setReceipts]=useState<ReceiptSummary[]>([]);const [products,setProducts]=useState<Product[]>([]);const [lines,setLines]=useState<EditLine[]>([]);
 const [loading,setLoading]=useState(true);const [busy,setBusy]=useState(false);const [error,setError]=useState('');const [actionError,setActionError]=useState('');const [success,setSuccess]=useState('');
 const [reason,setReason]=useState('');const [deliveryNote,setDeliveryNote]=useState('');const [deliveryNotes,setDeliveryNotes]=useState('');
 const load=useCallback(async()=>{if(!id)return;setLoading(true);try{const [d,r,p]=await Promise.all([getPO(id),listPOReceipts(id),listProducts()]);setData(d);setReceipts(r.items);setLines(originalLines(d));setProducts(p);setError('');}catch(e){setError(e instanceof Error?e.message:'Unable to load purchase order.')}finally{setLoading(false)}},[id]);
 useEffect(()=>{void load()},[load]);
 const editable=canEdit&&data?.purchase_order.status==='DRAFT';
 const invalid=lines.length===0||lines.some(l=>!l.product_id||!l.quantity.valid||!l.quantity.baseQuantity||l.quantity.baseQuantity==='0'||(l.unit_price_zar!==''&&!PRICE.test(l.unit_price_zar)))||new Set(lines.map(l=>l.product_id)).size!==lines.length;
 const initial=useMemo(()=>data?originalComparable(data):'', [data]);
 const changed=JSON.stringify(lines.map(l=>[l.product_id,l.quantity.packId,l.quantity.packQuantity,l.quantity.looseQuantity,l.unit_price_zar]))!==initial;
 function originalComparable(d:PODetail){return JSON.stringify(d.lines.map(l=>[l.product_id,l.selected_pack_id,l.selected_pack_id?l.pack_quantity_snapshot??'0':l.ordered_base_quantity,l.selected_pack_id?l.loose_quantity_snapshot??'0':'0',l.unit_price_zar??'']));}
 function edit(index:number,patch:Partial<EditLine>){setLines(xs=>xs.map((l,i)=>i===index?{...l,...patch}:l));setActionError('');setSuccess('');}
 async function act(fn:()=>Promise<unknown>,message:string){if(busy)return;setBusy(true);setActionError('');setSuccess('');try{await fn();await load();setSuccess(message)}catch(e){setActionError(e instanceof Error?e.message:'Request failed.')}finally{setBusy(false)}}
 async function save(){if(!id||!editable||invalid)return;await act(()=>savePOLines(id,lines.map(l=>({product_id:l.product_id,quantity:{pack_id:l.quantity.packId,pack_quantity:l.quantity.packQuantity,loose_quantity:l.quantity.looseQuantity},unit_price_zar:l.unit_price_zar.trim()||null}))),'Draft order lines saved.');}
 async function changeStatus(mode:'send'|'close'|'cancel'){if(!id||!manager)return;const po=data?.purchase_order;if(!po)return;if(mode==='send'&&(!po||po.status!=='DRAFT'||changed||data.lines.length===0))return;const prompt=mode==='send'?'Issue this PO? Line quantities will become immutable. No email is sent automatically.':mode==='close'?'Close outstanding stock without changing inventory?':'Cancel this PO?';if(!window.confirm(prompt))return;
 await act(()=>mode==='send'?sendPO(id):mode==='close'?closePO(id,reason):cancelPO(id,reason),mode==='send'?'PO issued; supplier email remains pending manual delivery.':mode==='close'?'Purchase order closed short.':'Purchase order cancelled.');setReason('');}
 async function makeReceipt(e:FormEvent){e.preventDefault();if(!id||!canEdit||!deliveryNote.trim()||busy)return;setBusy(true);setActionError('');try{const r=await createPOReceipt(id,deliveryNote,deliveryNotes);navigate(`/receiving/${r.receipt.receipt_id}`)}catch(e){setActionError(e instanceof Error?e.message:'Unable to create linked GRN.')}finally{setBusy(false)}}
 const status = data?.purchase_order.status;

 const receiving =
    status === 'SENT' || status === 'PARTIAL';

const outstanding =
    data?.lines.reduce(
        (total, line) =>
            total + databaseWholeBigInt(line.outstanding_base_quantity),
        0n
    ) ?? 0n ;
 return <AppLayout><main className="po-workspace"><div className="po-no-print"><Link to="/purchase-orders" className="po-link">← Purchase orders</Link></div>
 {loading?<p role="status" className="po-state">Loading purchase order…</p>:error?<div className="po-state" role="alert"><p>{error}</p><button className="btn btn-secondary" onClick={()=>void load()}>Retry</button></div>:data?<>
 <header className="po-header"><div><p className="po-eyebrow">PURCHASE ORDER</p><h1>{data.purchase_order.po_no}</h1><p>{data.purchase_order.supplier_name} · {data.purchase_order.location_name}</p></div><div className="po-header-actions"><span className={`po-status po-status--${status?.toLowerCase()}`}>{status}</span><button className="btn btn-secondary po-no-print" onClick={()=>window.print()}><Printer size={16}/> Print summary</button><button className="btn btn-secondary po-no-print" disabled={loading||busy} onClick={()=>void load()}><RefreshCw size={15}/> Refresh</button></div></header>
 <section className="po-panel po-summary"><div><span>Supplier</span><strong>{data.purchase_order.supplier_name}</strong></div><div><span>Destination</span><strong>{data.purchase_order.location_name}</strong></div><div><span>Created</span><strong>{new Date(data.purchase_order.created_at).toLocaleString()}</strong></div><div><span>Outstanding</span><strong>{outstanding.toString()} base units</strong></div><div><span>Supplier email</span><strong>{data.purchase_order.email_status??'Not issued'}</strong></div><div><span>Recipient</span><strong>{data.purchase_order.email_recipient??'—'}</strong></div></section>
 {status==='SENT'&&<p className="po-warning po-no-print"><ShieldAlert size={17}/> PO issued in the application. Email has not been automatically delivered to the supplier.</p>}
 <section className="po-panel"><div className="po-panel-header"><PackagePlus size={18}/><h2>Order lines</h2><span className="po-muted">Base quantities are authoritative</span></div>
 {editable?<div className="po-edit-lines">{lines.map((l,i)=>{const product=products.find(p=>p.product_id===l.product_id);return <article className="po-line-edit" key={l.key}><div className="po-line-heading"><strong>Line {i+1}</strong><button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>setLines(xs=>xs.filter(x=>x.key!==l.key))}>Remove</button></div><label className="field"><span className="field-label">Product</span><select className="field-select" value={l.product_id} disabled={busy} onChange={e=>edit(i,{product_id:e.target.value,quantity:emptyQtyInputValue()})}><option value="">Choose a product</option>{products.filter(p=>p.status!=='inactive').map(p=><option key={p.product_id} value={p.product_id}>{p.name} ({p.sku})</option>)}</select></label><QtyInput productId={l.product_id} unitOfMeasure={product?.unit_of_measure??'units'} label="Ordered quantity" value={l.quantity} allowZero={false} disabled={busy} onChange={v=>edit(i,{quantity:v})}/><label className="field"><span className="field-label">Price per base unit in ZAR (optional)</span><input className="field-input" inputMode="decimal" value={l.unit_price_zar} disabled={busy} onChange={e=>edit(i,{unit_price_zar:e.target.value})} placeholder="e.g. 12.5000"/></label></article>})}<div className="po-actions po-no-print"><button className="btn btn-secondary" disabled={busy||lines.length>=100} onClick={()=>setLines(xs=>[...xs,blank()])}>Add product</button><button className="btn btn-primary" disabled={busy||invalid||!changed} onClick={()=>void save()}>{busy?'Saving…':'Save draft lines'}</button></div>{changed&&<p className="po-muted" role="status">Save all draft changes before issuing the order.</p>}</div>:<div className="po-table-scroll"><table className="data-table"><thead><tr><th>Product</th><th>Ordered (base)</th><th>Received</th><th>Outstanding</th><th>Ordered packs snapshot</th><th>Unit price (ZAR)</th><th>Line total</th></tr></thead><tbody>{data.lines.map(l=><tr key={l.purchase_order_line_id}><td>{l.product_name}<small className="po-small">{l.sku}</small></td><td>{l.ordered_base_quantity}</td><td>{l.received_base_quantity}</td><td>{l.outstanding_base_quantity}</td><td>{l.selected_pack_id?`${l.pack_quantity_snapshot} × ${l.pack_factor_snapshot} + ${l.loose_quantity_snapshot}`:'Base units'}</td><td>{displayMoney(l.unit_price_zar)}</td><td>{displayMoney(l.line_total_zar)}</td></tr>)}</tbody></table></div>}
 </section>
 {manager&&(status==='DRAFT'||receiving)&&<section className="po-panel po-no-print"><div className="po-panel-header"><Send size={18}/><h2>Manager actions</h2></div><div className="po-actions">{status==='DRAFT'&&<button className="btn btn-primary" disabled={busy||changed||data.lines.length===0} onClick={()=>void changeStatus('send')}>Issue PO</button>}{(receiving||status==='DRAFT')&&<label className="field po-reason"><span className="field-label">Reason (required for close/cancel)</span><input className="field-input" maxLength={2000} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>}{receiving&&outstanding>0n&&<button className="btn btn-secondary" disabled={busy||!reason.trim()} onClick={()=>void changeStatus('close')}>Close short</button>}{(status==='DRAFT'||status==='SENT')&&<button className="btn btn-secondary" disabled={busy||!reason.trim()} onClick={()=>void changeStatus('cancel')}>Cancel PO</button>}</div></section>}
 {receiving&&canEdit&&<section className="po-panel po-no-print"><div className="po-panel-header"><FileText size={18}/><h2>Receive goods against this PO</h2></div><form className="po-create-grid" onSubmit={e=>void makeReceipt(e)}><label className="field"><span className="field-label">Supplier delivery note (required)</span><input className="field-input" required maxLength={255} value={deliveryNote} onChange={e=>setDeliveryNote(e.target.value)} placeholder="Supplier delivery reference"/></label><label className="field"><span className="field-label">Receiving notes (optional)</span><input className="field-input" value={deliveryNotes} maxLength={2000} onChange={e=>setDeliveryNotes(e.target.value)}/></label><button className="btn btn-primary" disabled={busy||!deliveryNote.trim()}>Create linked GRN</button></form></section>}
 <section className="po-panel po-no-print"><div className="po-panel-header"><FileText size={18}/><h2>Linked goods receipts</h2><span className="po-muted">{receipts.length} document(s)</span></div>{receipts.length===0?<p className="po-state">No linked GRNs yet. Draft receipts do not reduce on-order stock.</p>:<div className="po-table-scroll"><table className="data-table"><thead><tr><th>GRN</th><th>Delivery note</th><th>Status</th><th>Created</th><th></th></tr></thead><tbody>{receipts.map(r=><tr key={r.receipt_id}><td>{r.receipt_no}</td><td>{r.delivery_note}</td><td>{r.status.toUpperCase()}</td><td>{new Date(r.created_at).toLocaleString()}</td><td><Link className="po-link" to={`/receiving/${r.receipt_id}`}>View receipt</Link></td></tr>)}</tbody></table></div>}</section>
 {actionError&&<p role="alert" className="po-error po-no-print">{actionError}</p>}{success&&<p role="status" className="po-success po-no-print">{success}</p>}
 </>:<p role="alert">Purchase order not found.</p>}</main></AppLayout>
}

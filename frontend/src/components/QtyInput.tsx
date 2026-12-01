import { useEffect, useId, useMemo, useState } from 'react';
import { Package, RefreshCw } from 'lucide-react';
import { getProductPacks, type ProductPack } from '../services/productPacksApi';

const WHOLE = /^(?:0|[1-9][0-9]*)$/;
const MAX_DIGITS = 60;

export type QtyInputValue = {
  /** Base-unit result for displaying previews. Backend must recalculate it independently. */
  baseQuantity: string | null;
  packId: string | null;
  packQuantity: string;
  looseQuantity: string;
  valid: boolean;
};

type QtyInputProps = {
  productId: string;
  unitOfMeasure: string;
  value: QtyInputValue;
  onChange: (value: QtyInputValue) => void;
  label?: string;
  disabled?: boolean;
  /** Counting and receiving allow zero; movements and dispatch typically require positive quantities. */
  allowZero?: boolean;
  /** Allows a parent to limit selection when a record is final/readonly. */
  readOnly?: boolean;
};

export function emptyQtyInputValue(): QtyInputValue {
  return { baseQuantity: '0', packId: null, packQuantity: '0', looseQuantity: '0', valid: true };
}

/** UI preview only. Never use this as the source of truth in a stock-changing endpoint. */
export function previewWholeQuantity(
  packQuantity: string,
  looseQuantity: string,
  factor: string,
  allowZero = true,
): string | null {
  const accepted = (input: string) => input.length <= MAX_DIGITS && WHOLE.test(input);
  if (!accepted(packQuantity) || !accepted(looseQuantity) || !accepted(factor) || factor === '0') return null;
  const result = BigInt(packQuantity) * BigInt(factor) + BigInt(looseQuantity);
  if (result.toString().length > 100 || (!allowZero && result === 0n)) return null;
  return result.toString();
}

export default function QtyInput({
  productId,
  unitOfMeasure,
  value,
  onChange,
  label = 'Quantity',
  disabled = false,
  readOnly = false,
  allowZero = true,
}: QtyInputProps) {
  const id = useId();
  const [packs, setPacks] = useState<ProductPack[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const locked = disabled || readOnly || !productId;

  useEffect(() => {
    if (!productId) {
      setPacks([]);
      setLoadError('');
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    getProductPacks(productId, controller.signal)
      .then(items => { if (!controller.signal.aborted) setPacks(items); })
      .catch(error => {
        if (controller.signal.aborted) return;
        setPacks([]);
        setLoadError(error instanceof Error ? error.message : 'Unable to load packs.');
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [productId, retry]);

  const selectedPack = packs.find(pack => pack.pack_id === value.packId);
  const packMissing = value.packId !== null && !selectedPack;
  const factor = selectedPack?.qty ?? '1';
  const baseQuantity = useMemo(() =>
    packMissing ? null : previewWholeQuantity(value.packQuantity, value.looseQuantity, factor, allowZero),
    [value.packQuantity, value.looseQuantity, factor, allowZero, packMissing],
  );

  function update(next: Pick<QtyInputValue, 'packId' | 'packQuantity' | 'looseQuantity'>, nextFactor: string) {
    const result = previewWholeQuantity(next.packQuantity, next.looseQuantity, nextFactor, allowZero);
    onChange({ ...next, baseQuantity: result, valid: result !== null });
  }

  return (
    <div className="f10-qty-input" role="group" aria-label={label}>
      <div className="f10-qty-input__heading"><Package size={17} aria-hidden="true" /><strong>{label}</strong></div>
      <div className="f10-qty-input__fields">
        <div className="field">
          <label className="field-label" htmlFor={`${id}-mode`}>Quantity type</label>
          <select
            id={`${id}-mode`}
            className="field-select"
            value={value.packId ?? ''}
            disabled={locked || loading || Boolean(loadError)}
            onChange={event => {
              const packId = event.target.value || null;
              const pack = packs.find(item => item.pack_id === packId);
              update({ packId, packQuantity: '0', looseQuantity: '0' }, pack?.qty ?? '1');
            }}
          >
            <option value="">Base units ({unitOfMeasure})</option>
            {packs.map(pack => <option key={pack.pack_id} value={pack.pack_id}>{pack.name} ({pack.qty} {unitOfMeasure})</option>)}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor={`${id}-packs`}>{value.packId ? 'Number of packs' : `Number of ${unitOfMeasure}`}</label>
          <input
            id={`${id}-packs`}
            className="field-input"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={value.packQuantity}
            disabled={locked}
            aria-invalid={baseQuantity === null}
            onChange={event => update({ ...value, packQuantity: event.target.value }, factor)}
          />
        </div>
        {value.packId && <div className="field">
          <label className="field-label" htmlFor={`${id}-loose`}>Loose {unitOfMeasure}</label>
          <input
            id={`${id}-loose`}
            className="field-input"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={value.looseQuantity}
            disabled={locked}
            aria-invalid={baseQuantity === null}
            onChange={event => update({ ...value, looseQuantity: event.target.value }, factor)}
          />
        </div>}
      </div>
      {loading && <p className="field-hint" role="status">Loading available packs…</p>}
      {loadError && <div className="f10-qty-input__error" role="alert"><span>{loadError}</span><button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => setRetry(old => old + 1)}><RefreshCw size={14} aria-hidden="true" /> Retry</button></div>}
      {!loading && !loadError && packs.length === 0 && <p className="field-hint">No saved packs. Enter base units directly.</p>}
      <div className="f10-qty-input__preview" aria-live="polite">
        {baseQuantity === null ? (
          <span className="field-error">Enter valid whole numbers{!allowZero ? ' greater than zero' : ''}{packMissing ? '; selected pack is unavailable' : ''}.</span>
        ) : (
          <><span>{value.packId ? `${value.packQuantity} × ${factor} + ${value.looseQuantity}` : value.packQuantity}</span><strong>= {baseQuantity} {unitOfMeasure}</strong></>
        )}
      </div>
    </div>
  );
}

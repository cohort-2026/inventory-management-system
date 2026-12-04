
import type { PoolClient } from 'pg';
import type {
  MovementType,
  PostMovementInput,
} from './stockMovementService';
import { StockRuleError, assertActiveStockProduct } from './stockRules';

type ApprovalMovementInput = Omit<
  PostMovementInput,
  'user_id' | 'quantity'
>;

export type PendingMovementRequest = {
  request_id: string;
  status: 'PENDING';
  movement_type: MovementType;
  quantity: string;
  estimated_unit_cost: string | null;
  estimated_value: string | null;
  cost_estimate_unavailable: boolean;
  created_at: Date;
};

type ThresholdRow = {
  value_threshold: string;
  quantity_threshold: string;
};

type CostRow = {
  unit_cost: string | null;
};

type LocationRow = {
  status: string;
};

type ReasonRow = {
  requires_note: boolean;
};

function isApprovalMovement(input: ApprovalMovementInput): boolean {
  return (
    input.movement_type === 'WRITE_OFF' ||
    (
      input.movement_type === 'ADJUSTMENT' &&
      input.direction === 'decrease'
    )
  );
}

/**
 * Creates a pending approval request when a stock loss meets
 * either configured threshold.
 *
 * Returns null when the movement can be posted immediately.
 * This function must run inside the caller's transaction.
 */
export async function createMovementRequestIfRequired(
  client: PoolClient,
  input: ApprovalMovementInput,
  quantity: string,
  requesterId: string,
): Promise<PendingMovementRequest | null> {
  if (!isApprovalMovement(input)) {
    return null;
  }

  await assertActiveStockProduct(client, input.product_id);

  const productResult = await client.query<{
    unit_of_measure: string;
  }>(
    `SELECT unit_of_measure
     FROM public.products
     WHERE product_id = $1
     FOR SHARE`,
    [input.product_id],
  );

  const product = productResult.rows[0];

  if (!product) {
    throw new StockRuleError(404, 'Product not found.');
  }

  if (
    product.unit_of_measure.toLowerCase() === 'each' &&
    !/^\d+(?:\.0+)?$/.test(quantity)
  ) {
    throw new StockRuleError(
      400,
      'Products measured as each must use whole-number quantities.',
    );
  }

  const locationResult = await client.query<LocationRow>(
    `SELECT status
     FROM public.locations
     WHERE location_id = $1
     FOR SHARE`,
    [input.location_id],
  );

  const location = locationResult.rows[0];

  if (!location) {
    throw new StockRuleError(404, 'Location not found.');
  }

  if (location.status !== 'active') {
    throw new StockRuleError(
      400,
      'Inactive locations cannot receive stock movements.',
    );
  }

  const reasonResult = await client.query<ReasonRow>(
    `SELECT requires_note
     FROM public.reason_codes
     WHERE reason_code_id = $1
       AND movement_type = $2
       AND active = true`,
    [input.reason_code_id, input.movement_type],
  );

  const reason = reasonResult.rows[0];

  if (!reason) {
    throw new StockRuleError(
      400,
      'The selected reason code is invalid, inactive, or does not match the movement type.',
    );
  }

  if (reason.requires_note && !input.notes?.trim()) {
    throw new StockRuleError(
      400,
      'A note is required for the selected reason code.',
    );
  }

  const thresholdResult = await client.query<ThresholdRow>(
    `SELECT value_threshold::text, quantity_threshold::text
     FROM public.movement_approval_settings
     WHERE settings_id = true
     FOR SHARE`,
  );

  const thresholds = thresholdResult.rows[0];

  if (!thresholds) {
    throw new Error('Movement approval thresholds are not configured.');
  }

  // Read the most recent posted GRN unit cost for this product.
  // A missing cost is deliberately treated as requiring review.
  const costResult = await client.query<CostRow>(
    `SELECT gl.unit_cost::text AS unit_cost
     FROM public.goods_receipt_lines gl
     INNER JOIN public.goods_receipts gr
       ON gr.receipt_id = gl.receipt_id
     WHERE gl.product_id = $1
       AND gr.status = 'POSTED'
       AND gr.posted_at IS NOT NULL
     ORDER BY gr.posted_at DESC, gr.receipt_id DESC
     LIMIT 1`,
    [input.product_id],
  );

  const unitCost = costResult.rows[0]?.unit_cost ?? null;

  const estimateResult = await client.query<{
    estimated_value: string | null;
    quantity_requires_approval: boolean;
    value_requires_approval: boolean;
  }>(
    `SELECT
       CASE
         WHEN $2::numeric IS NULL THEN NULL
         ELSE ($1::numeric * $2::numeric)::text
       END AS estimated_value,
       $1::numeric >= $3::numeric AS quantity_requires_approval,
       CASE
         WHEN $2::numeric IS NULL THEN true
         ELSE ($1::numeric * $2::numeric) >= $4::numeric
       END AS value_requires_approval`,
    [
      quantity,
      unitCost,
      thresholds.quantity_threshold,
      thresholds.value_threshold,
    ],
  );

  const estimate = estimateResult.rows[0];

  if (!estimate) {
    throw new Error('Unable to calculate the movement approval estimate.');
  }

  const requiresApproval =
    estimate.quantity_requires_approval ||
    estimate.value_requires_approval;

  if (!requiresApproval) {
    return null;
  }

  const insertResult = await client.query<PendingMovementRequest>(
    `INSERT INTO public.movement_requests (
       product_id,
       location_id,
       requested_by,
       movement_type,
       quantity,
       direction,
       reason_code_id,
       reference_no,
       notes,
       estimated_unit_cost,
       estimated_value
     )
     VALUES (
       $1, $2, $3, $4, $5::numeric,
       $6, $7, $8, $9, $10::numeric, $11::numeric
     )
     RETURNING
       request_id,
       status,
       movement_type,
       quantity::text AS quantity,
       estimated_unit_cost::text AS estimated_unit_cost,
       estimated_value::text AS estimated_value,
       created_at`,
    [
      input.product_id,
      input.location_id,
      requesterId,
      input.movement_type,
      quantity,
      input.direction ?? null,
      input.reason_code_id,
      input.reference_no ?? null,
      input.notes ?? null,
      unitCost,
      estimate.estimated_value,
    ],
  );

  const request = insertResult.rows[0];

  if (!request) {
    throw new Error('Unable to create the movement approval request.');
  }

  return {
    ...request,
    cost_estimate_unavailable: unitCost === null,
  };
}

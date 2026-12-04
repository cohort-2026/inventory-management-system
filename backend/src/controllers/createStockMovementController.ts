
import type { Response } from 'express';
import type { SessionAuthenticatedRequest } from '../middleware/requireSession';

import {
  withTransaction,
  TransactionConcurrencyError,
} from '../db/withTransaction';

import { StockRuleError } from '../services/stockRules';

import {
  convertProductQuantity,
  nonnegativeInteger,
  positiveInteger,
  ProductPackError,
} from '../services/productPackService';

import {
  postMovement,
  type MovementType,
  type PostMovementInput,
} from '../services/stockMovementService';

import {
  createMovementRequestIfRequired,
} from '../services/movementApprovalService';

type CreateMovementInput = Omit<
  PostMovementInput,
  'user_id' | 'quantity'
> & {
  /** Legacy base-unit input remains supported, but must be a whole integer. */
  quantity?: string;

  /** Pack-aware input: authoritative conversion happens inside the posting transaction. */
  pack_id?: string | null;
  pack_quantity?: string;
  loose_quantity?: string;
};

type PgError = Error & {
  code?: string;
};

class RequestError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'RequestError';
  }
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ALLOWED_MOVEMENT_TYPES = new Set<MovementType>([
  'RECEIPT',
  'SALE',
  'CUSTOMER_RETURN',
  'WRITE_OFF',
  'ADJUSTMENT',
]);

const FIELDS = new Set([
  'product_id',
  'location_id',
  'movement_type',
  'quantity',
  'pack_id',
  'pack_quantity',
  'loose_quantity',
  'reason_code_id',
  'direction',
  'reference_no',
  'notes',
]);

function parseCreateMovement(
  body: unknown,
): CreateMovementInput {
  if (
    body === null ||
    typeof body !== 'object' ||
    Array.isArray(body)
  ) {
    throw new RequestError(
      400,
      'Body must be a JSON object.',
    );
  }

  const data = body as Record<string, unknown>;

  const unknown = Object.keys(data).filter(
    (field) => !FIELDS.has(field),
  );

  if (unknown.length > 0) {
    throw new RequestError(
      400,
      `Unknown field(s): ${unknown.join(', ')}.`,
    );
  }

  if (
    typeof data.product_id !== 'string' ||
    !UUID_REGEX.test(data.product_id)
  ) {
    throw new RequestError(
      400,
      'product_id must be a valid UUID.',
    );
  }

  if (
    typeof data.location_id !== 'string' ||
    !UUID_REGEX.test(data.location_id)
  ) {
    throw new RequestError(
      400,
      'location_id must be a valid UUID.',
    );
  }

  if (
    typeof data.movement_type !== 'string' ||
    !ALLOWED_MOVEMENT_TYPES.has(
      data.movement_type as MovementType,
    )
  ) {
    throw new RequestError(
      400,
      'movement_type must be RECEIPT, SALE, CUSTOMER_RETURN, WRITE_OFF, or ADJUSTMENT.',
    );
  }

  if (
    typeof data.reason_code_id !== 'string' ||
    !UUID_REGEX.test(data.reason_code_id)
  ) {
    throw new RequestError(
      400,
      'reason_code_id must be a valid UUID.',
    );
  }

  if (
    data.direction !== undefined &&
    data.direction !== 'increase' &&
    data.direction !== 'decrease'
  ) {
    throw new RequestError(
      400,
      'direction must be increase or decrease.',
    );
  }

  if (
    data.reference_no !== undefined &&
    data.reference_no !== null &&
    (
      typeof data.reference_no !== 'string' ||
      !data.reference_no.trim() ||
      data.reference_no.trim().length > 60
    )
  ) {
    throw new RequestError(
      400,
      'reference_no must be a non-empty string of at most 60 characters.',
    );
  }

  if (
    data.notes !== undefined &&
    data.notes !== null &&
    (
      typeof data.notes !== 'string' ||
      data.notes.trim().length > 2000
    )
  ) {
    throw new RequestError(
      400,
      'notes must be a string or null (maximum 2000 characters).',
    );
  }

  // Do not accept calculated quantities or user-controlled conversion factors.
  // Base-unit and pack-mode requests are mutually exclusive.
  const hasPackFields = [
    'pack_id',
    'pack_quantity',
    'loose_quantity',
  ].some((field) =>
    Object.prototype.hasOwnProperty.call(data, field),
  );

  if (
    hasPackFields &&
    Object.prototype.hasOwnProperty.call(data, 'quantity')
  ) {
    throw new RequestError(
      400,
      'Supply quantity OR pack_id/pack_quantity/loose_quantity, not both.',
    );
  }

  let baseQuantity: string | undefined;
  let packId: string | null | undefined;
  let packQuantity: string | undefined;
  let looseQuantity: string | undefined;

  if (hasPackFields) {
    if (
      data.pack_id !== null &&
      (
        typeof data.pack_id !== 'string' ||
        !UUID_REGEX.test(data.pack_id)
      )
    ) {
      throw new RequestError(
        400,
        'pack_id must be a UUID or null.',
      );
    }

    if (
      data.pack_quantity === undefined ||
      data.loose_quantity === undefined
    ) {
      throw new RequestError(
        400,
        'pack_quantity and loose_quantity are required.',
      );
    }

    packId = data.pack_id as string | null;

    packQuantity = nonnegativeInteger(
      data.pack_quantity,
      'pack_quantity',
    );

    looseQuantity = nonnegativeInteger(
      data.loose_quantity,
      'loose_quantity',
    );

    if (
      packId === null &&
      looseQuantity !== '0'
    ) {
      throw new RequestError(
        400,
        'Loose quantity must be zero when entering base units.',
      );
    }

    if (
      packQuantity === '0' &&
      looseQuantity === '0'
    ) {
      throw new RequestError(
        400,
        'Movement quantity must exceed zero.',
      );
    }
  } else {
    baseQuantity = positiveInteger(
      data.quantity,
      'quantity',
    );
  }

  const movementType =
    data.movement_type as MovementType;

  if (
    (
      movementType === 'RECEIPT' ||
      movementType === 'SALE'
    ) &&
    (
      typeof data.reference_no !== 'string' ||
      !data.reference_no.trim()
    )
  ) {
    throw new RequestError(
      400,
      `reference_no is required for ${movementType}.`,
    );
  }

  if (
    movementType === 'ADJUSTMENT' &&
    data.direction !== 'increase' &&
    data.direction !== 'decrease'
  ) {
    throw new RequestError(
      400,
      'direction is required for ADJUSTMENT.',
    );
  }

  // Build a fully defined branch so optional fields are never emitted as undefined.
  // This is required by exactOptionalPropertyTypes.
  const quantityFields: Pick<
    CreateMovementInput,
    | 'quantity'
    | 'pack_id'
    | 'pack_quantity'
    | 'loose_quantity'
  > = hasPackFields
    ? {
        pack_id: packId as string | null,
        pack_quantity: packQuantity as string,
        loose_quantity: looseQuantity as string,
      }
    : {
        quantity: baseQuantity as string,
      };

  return {
    product_id: data.product_id,
    location_id: data.location_id,
    movement_type: movementType,
    ...quantityFields,
    reason_code_id: data.reason_code_id,

    ...(data.direction !== undefined
      ? {
          direction: data.direction as
            | 'increase'
            | 'decrease',
        }
      : {}),

    reference_no:
      typeof data.reference_no === 'string'
        ? data.reference_no.trim()
        : null,

    notes:
      typeof data.notes === 'string'
        ? data.notes.trim() || null
        : null,
  };
}

// POST /api/stock-movements
export async function createStockMovement(
  req: SessionAuthenticatedRequest,
  res: Response,
): Promise<void> {
  let input: CreateMovementInput;

  try {
    input = parseCreateMovement(req.body);
  } catch (error) {
    if (
      error instanceof RequestError ||
      error instanceof StockRuleError ||
      error instanceof ProductPackError
    ) {
      res.status(error.statusCode).json({
        error: error.message,
      });
      return;
    }

    throw error;
  }

  const userId = req.authenticatedUser?.id;

  if (!userId) {
    res.status(401).json({
      error: 'Authentication required.',
    });
    return;
  }

  try {
    const outcome = await withTransaction(
      async (client) => {
        let quantity = input.quantity;

        if (input.pack_quantity !== undefined) {
          // The request cannot supply a factor or computed base units.
          const packed = input.pack_quantity === '0'
            ? '0'
            : (
                await convertProductQuantity(client, {
                  product_id: input.product_id,
                  pack_id: input.pack_id ?? null,
                  quantity: input.pack_quantity,
                })
              ).base_quantity;

          const loose = nonnegativeInteger(
            input.loose_quantity,
            'loose_quantity',
          );

          quantity = (
            BigInt(packed) + BigInt(loose)
          ).toString();

          if (
            quantity.length > 100 ||
            quantity === '0'
          ) {
            throw new RequestError(
              400,
              'Converted movement quantity is invalid.',
            );
          }

          // Prevent a zero-pack request from bypassing pack/product validation.
          if (input.pack_quantity === '0') {
            await convertProductQuantity(client, {
              product_id: input.product_id,
              pack_id: input.pack_id ?? null,
              quantity: '1',
            });
          }
        }

        if (!quantity) {
          throw new RequestError(
            400,
            'A quantity is required.',
          );
        }

        const {
          pack_id: _packId,
          pack_quantity: _packQty,
          loose_quantity: _looseQty,
          ...movementInput
        } = input;

        // F14: check approval requirements before changing stock.
        const request =
          await createMovementRequestIfRequired(
            client,
            movementInput,
            quantity,
            userId,
          );

        if (request) {
          return {
            kind: 'pending' as const,
            request,
          };
        }

        // Existing movement posting remains unchanged for movements
        // that do not require Manager approval.
        const movement = await postMovement(
          client,
          {
            ...movementInput,
            quantity,
            user_id: userId,
          },
        );

        return {
          kind: 'posted' as const,
          movement,
        };
      },
    );

    if (outcome.kind === 'pending') {
      res.status(202).json({
        request: outcome.request,
        message:
          'Movement submitted for Manager approval. Stock has not been changed.',
      });
      return;
    }

    res.status(201).json({
      movement: outcome.movement,
    });
  } catch (error) {
    if (error instanceof TransactionConcurrencyError) {
      res.status(503).json({
        error: error.message,
      });
      return;
    }

    if (
      error instanceof StockRuleError ||
      error instanceof ProductPackError
    ) {
      res.status(error.statusCode).json({
        error: error.message,
      });
      return;
    }

    if (error instanceof RequestError) {
      res.status(error.statusCode).json({
        error: error.message,
      });
      return;
    }

    const pgError = error as PgError;

    if (pgError.code === '23514') {
      res.status(400).json({
        error:
          'The movement violates a stock validation rule.',
      });
      return;
    }

    if (pgError.code === '23503') {
      res.status(400).json({
        error:
          'One or more supplied references do not exist.',
      });
      return;
    }

    console.error(
      'Stock movement creation failed:',
      error,
    );

    res.status(500).json({
      error: 'Unable to create stock movement.',
    });
  }
}

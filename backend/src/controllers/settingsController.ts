
import type { Response } from 'express';

import type { RoleAuthenticatedRequest } from '../middleware/customRequireRole';
import { dbPool } from '../db/pool';

type ThresholdSettings = {
  settings_id: boolean;
  value_threshold: string;
  quantity_threshold: string;
  updated_by: string | null;
  created_at: Date;
  updated_at: Date;
};

class SettingsRequestError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'SettingsRequestError';
  }
}

function parseThreshold(
  value: unknown,
  field: string,
): string {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0
  ) {
    throw new SettingsRequestError(
      400,
      `${field} must be a non-negative number.`,
    );
  }

  const decimalPlaces = value.toString().split('.')[1]?.length ?? 0;

  if (decimalPlaces > 4) {
    throw new SettingsRequestError(
      400,
      `${field} cannot have more than 4 decimal places.`,
    );
  }

  if (value > 99999999999999.9999) {
    throw new SettingsRequestError(
      400,
      `${field} is too large.`,
    );
  }

  return value.toString();
}

function sendSettingsError(
  res: Response,
  error: unknown,
): void {
  if (error instanceof SettingsRequestError) {
    res.status(error.statusCode).json({
      error: error.message,
    });
    return;
  }

  console.error('Movement approval settings error:', error);

  res.status(500).json({
    error: 'Unable to process movement approval settings.',
  });
}

/**
 * GET /api/settings/thresholds
 * Manager-only.
 */
export async function getMovementApprovalThresholds(
  _req: RoleAuthenticatedRequest,
  res: Response,
): Promise<void> {
  try {
    // Ensure the singleton row exists, including on a newly migrated database.
    await dbPool.query(
      `INSERT INTO public.movement_approval_settings (
         settings_id,
         value_threshold,
         quantity_threshold
       )
       VALUES (true, 500, 20)
       ON CONFLICT (settings_id) DO NOTHING`,
    );

    const result = await dbPool.query<ThresholdSettings>(
      `SELECT
         settings_id,
         value_threshold::text AS value_threshold,
         quantity_threshold::text AS quantity_threshold,
         updated_by,
         created_at,
         updated_at
       FROM public.movement_approval_settings
       WHERE settings_id = true`,
    );

    const settings = result.rows[0];

    if (!settings) {
      res.status(500).json({
        error: 'Movement approval settings could not be loaded.',
      });
      return;
    }

    res.status(200).json({
      thresholds: settings,
    });
  } catch (error) {
    sendSettingsError(res, error);
  }
}

/**
 * PUT /api/settings/thresholds
 * Manager-only.
 *
 * Expected body:
 * {
 *   "value_threshold": 500,
 *   "quantity_threshold": 20
 * }
 */
export async function updateMovementApprovalThresholds(
  req: RoleAuthenticatedRequest,
  res: Response,
): Promise<void> {
  const managerId = req.authenticatedUser?.id;

  if (!managerId) {
    res.status(401).json({
      error: 'Authentication required.',
    });
    return;
  }

  try {
    if (
      req.body === null ||
      typeof req.body !== 'object' ||
      Array.isArray(req.body)
    ) {
      throw new SettingsRequestError(
        400,
        'Request body must be a JSON object.',
      );
    }

    const body = req.body as Record<string, unknown>;
    const allowedFields = new Set([
      'value_threshold',
      'quantity_threshold',
    ]);

    const unknownFields = Object.keys(body).filter(
      (field) => !allowedFields.has(field),
    );

    if (unknownFields.length > 0) {
      throw new SettingsRequestError(
        400,
        `Unknown field(s): ${unknownFields.join(', ')}.`,
      );
    }

    const valueThreshold = parseThreshold(
      body.value_threshold,
      'value_threshold',
    );

    const quantityThreshold = parseThreshold(
      body.quantity_threshold,
      'quantity_threshold',
    );

    const result = await dbPool.query<ThresholdSettings>(
      `INSERT INTO public.movement_approval_settings (
         settings_id,
         value_threshold,
         quantity_threshold,
         updated_by,
         updated_at
       )
       VALUES (true, $1::numeric, $2::numeric, $3, NOW())
       ON CONFLICT (settings_id)
       DO UPDATE SET
         value_threshold = EXCLUDED.value_threshold,
         quantity_threshold = EXCLUDED.quantity_threshold,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()
       RETURNING
         settings_id,
         value_threshold::text AS value_threshold,
         quantity_threshold::text AS quantity_threshold,
         updated_by,
         created_at,
         updated_at`,
      [
        valueThreshold,
        quantityThreshold,
        managerId,
      ],
    );

    res.status(200).json({
      message: 'Movement approval thresholds updated successfully.',
      thresholds: result.rows[0],
    });
  } catch (error) {
    sendSettingsError(res, error);
  }
}

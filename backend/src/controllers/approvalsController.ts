
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';

import type { SessionAuthenticatedRequest } from '../middleware/requireSession';
import type { RoleAuthenticatedRequest } from '../middleware/customRequireRole';

import {
  withTransaction,
  TransactionConcurrencyError,
} from '../db/withTransaction';

import {
  postMovement,
  type MovementType,
  type MovementDirection,
} from '../services/stockMovementService';

import { StockRuleError } from '../services/stockRules';

type ApprovalStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'CANCELLED';

type ApprovalRequest = {
  request_id: string;
  product_id: string;
  location_id: string;
  requested_by: string;
  movement_type: MovementType;
  quantity: string;
  direction: MovementDirection | null;
  reason_code_id: string;
  reference_no: string | null;
  notes: string | null;
  estimated_unit_cost: string | null;
  estimated_value: string | null;
  status: ApprovalStatus;
  review_comment: string | null;
  posted_movement_id: string | null;
};

type ApprovalActionBody = {
  comment?: unknown;
};

class ApprovalRequestError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApprovalRequestError';
  }
}

function getUserId(
  req: SessionAuthenticatedRequest,
): string | null {
  return req.authenticatedUser?.id ?? null;
}

function parseComment(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApprovalRequestError(
      400,
      'A review comment is required.',
    );
  }

  const comment = value.trim();

  if (comment.length > 2000) {
    throw new ApprovalRequestError(
      400,
      'The review comment cannot exceed 2000 characters.',
    );
  }

  return comment;
}

function parseRequestId(
  value: string | string[] | undefined,
): string {
  const uuidRegex =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (
    typeof value !== 'string' ||
    !uuidRegex.test(value)
  ) {
    throw new ApprovalRequestError(
      400,
      'A valid approval request ID is required.',
    );
  }

  return value;
}

function sendControllerError(
  res: Response,
  error: unknown,
): void {
  if (error instanceof ApprovalRequestError) {
    res.status(error.statusCode).json({
      error: error.message,
    });
    return;
  }

  if (error instanceof TransactionConcurrencyError) {
    res.status(503).json({
      error: error.message,
    });
    return;
  }

  if (error instanceof StockRuleError) {
    res.status(error.statusCode).json({
      error: error.message,
    });
    return;
  }

  console.error(
    'Movement approval operation failed:',
    error,
  );

  res.status(500).json({
    error: 'Unable to complete the approval request.',
  });
}

async function lockPendingRequest(
  client: PoolClient,
  requestId: string,
): Promise<ApprovalRequest> {
  const result = await client.query<ApprovalRequest>(
    `SELECT
       request_id,
       product_id,
       location_id,
       requested_by,
       movement_type,
       quantity::text AS quantity,
       direction,
       reason_code_id,
       reference_no,
       notes,
       estimated_unit_cost::text AS estimated_unit_cost,
       estimated_value::text AS estimated_value,
       status,
       review_comment,
       posted_movement_id
     FROM public.movement_requests
     WHERE request_id = $1
     FOR UPDATE`,
    [requestId],
  );

  const request = result.rows[0];

  if (!request) {
    throw new ApprovalRequestError(
      404,
      'Approval request not found.',
    );
  }

  if (request.status !== 'PENDING') {
    throw new ApprovalRequestError(
      409,
      `This request has already been ${request.status.toLowerCase()}.`,
    );
  }

  return request;
}

function preventSelfApproval(
  request: ApprovalRequest,
  managerId: string,
): void {
  if (request.requested_by === managerId) {
    throw new ApprovalRequestError(
      403,
      'You cannot approve or reject your own movement request.',
    );
  }
}

/**
 * GET /api/approvals
 * Manager-only approval inbox.
 */
export async function getApprovals(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    const statusValue = req.query.status;

    let status: ApprovalStatus | null = null;

    if (statusValue !== undefined) {
      const allowedStatuses: ApprovalStatus[] = [
        'PENDING',
        'APPROVED',
        'REJECTED',
        'CANCELLED',
      ];

      if (
        typeof statusValue !== 'string' ||
        !allowedStatuses.includes(statusValue as ApprovalStatus)
      ) {
        throw new ApprovalRequestError(
          400,
          'Invalid approval status filter.',
        );
      }

      status = statusValue as ApprovalStatus;
    }

    const result = await withTransaction(async (client) => {
      return client.query(
        `SELECT
           mr.request_id,
           mr.product_id,
           p.name AS product_name,
           p.sku AS product_sku,
           mr.location_id,
           l.name AS location_name,
           mr.requested_by,
           mr.movement_type,
           mr.quantity::text AS quantity,
           mr.direction,
           mr.reason_code_id,
           rc.label AS reason_label,
           mr.reference_no,
           mr.notes,
           mr.estimated_unit_cost::text AS estimated_unit_cost,
           mr.estimated_value::text AS estimated_value,
           (mr.estimated_unit_cost IS NULL) AS cost_estimate_unavailable,
           mr.status,
           mr.review_comment,
           mr.reviewed_by,
           mr.reviewed_at,
           mr.posted_movement_id,
           mr.created_at,
           mr.updated_at
         FROM public.movement_requests mr
         INNER JOIN public.products p
           ON p.product_id = mr.product_id
         INNER JOIN public.locations l
           ON l.location_id = mr.location_id
         LEFT JOIN public.reason_codes rc
           ON rc.reason_code_id = mr.reason_code_id
         WHERE ($1::text IS NULL OR mr.status = $1)
         ORDER BY
           CASE WHEN mr.status = 'PENDING' THEN 0 ELSE 1 END,
           mr.created_at DESC`,
        [status],
      );
    });

    res.status(200).json({
      approvals: result.rows,
    });
  } catch (error) {
    sendControllerError(res, error);
  }
}

/**
 * GET /api/approvals/mine
 * Allows a requester to check the status of their own requests.
 */
export async function getMyApprovalRequests(
  req: SessionAuthenticatedRequest,
  res: Response,
): Promise<void> {
  const userId = getUserId(req);

  if (!userId) {
    res.status(401).json({
      error: 'Authentication required.',
    });
    return;
  }

  try {
    const result = await withTransaction(async (client) => {
      return client.query(
        `SELECT
           mr.request_id,
           mr.product_id,
           p.name AS product_name,
           p.sku AS product_sku,
           mr.location_id,
           l.name AS location_name,
           mr.movement_type,
           mr.quantity::text AS quantity,
           mr.direction,
           mr.estimated_unit_cost::text AS estimated_unit_cost,
           mr.estimated_value::text AS estimated_value,
           (mr.estimated_unit_cost IS NULL) AS cost_estimate_unavailable,
           mr.status,
           mr.review_comment,
           mr.created_at,
           mr.reviewed_at
         FROM public.movement_requests mr
         INNER JOIN public.products p
           ON p.product_id = mr.product_id
         INNER JOIN public.locations l
           ON l.location_id = mr.location_id
         WHERE mr.requested_by = $1
         ORDER BY mr.created_at DESC`,
        [userId],
      );
    });

    res.status(200).json({
      requests: result.rows,
    });
  } catch (error) {
    sendControllerError(res, error);
  }
}

/**
 * POST /api/approvals/:id/approve
 * Manager-only. Posts the stock movement and finalizes the request atomically.
 */
export async function approveMovementRequest(
  req: RoleAuthenticatedRequest,
  res: Response,
): Promise<void> {
  const managerId = getUserId(req);

  if (!managerId) {
    res.status(401).json({
      error: 'Authentication required.',
    });
    return;
  }

  try {
    const requestId = parseRequestId(req.params.id);
    const body = (req.body ?? {}) as ApprovalActionBody;
    const comment = parseComment(body.comment);

    const outcome = await withTransaction(async (client) => {
      const request = await lockPendingRequest(
        client,
        requestId,
      );

      preventSelfApproval(request, managerId);

      if (
        request.movement_type !== 'WRITE_OFF' &&
        request.movement_type !== 'ADJUSTMENT'
      ) {
        throw new ApprovalRequestError(
          400,
          'This request contains an unsupported movement type.',
        );
      }

      const movement = await postMovement(client, {
        product_id: request.product_id,
        location_id: request.location_id,
        user_id: request.requested_by,
        movement_type: request.movement_type,
        quantity: request.quantity,
        reason_code_id: request.reason_code_id,
        ...(request.direction
          ? { direction: request.direction }
          : {}),
        reference_no: request.reference_no,
        notes: request.notes,
      });

      await client.query(
        `UPDATE public.movement_requests
         SET status = 'APPROVED',
             reviewed_by = $2,
             review_comment = $3,
             reviewed_at = NOW(),
             posted_movement_id = $4,
             updated_at = NOW()
         WHERE request_id = $1`,
        [
          requestId,
          managerId,
          comment,
          movement.movement_id,
        ],
      );

      return {
        request_id: requestId,
        status: 'APPROVED' as const,
        movement,
      };
    });

    res.status(200).json({
      message: 'Movement request approved and stock movement posted.',
      ...outcome,
    });
  } catch (error) {
    sendControllerError(res, error);
  }
}

/**
 * POST /api/approvals/:id/reject
 * Manager-only. Rejection does not change inventory.
 */
export async function rejectMovementRequest(
  req: RoleAuthenticatedRequest,
  res: Response,
): Promise<void> {
  const managerId = getUserId(req);

  if (!managerId) {
    res.status(401).json({
      error: 'Authentication required.',
    });
    return;
  }

  try {
    const requestId = parseRequestId(req.params.id);
    const body = (req.body ?? {}) as ApprovalActionBody;
    const comment = parseComment(body.comment);

    const result = await withTransaction(async (client) => {
      const request = await lockPendingRequest(
        client,
        requestId,
      );

      preventSelfApproval(request, managerId);

      await client.query(
        `UPDATE public.movement_requests
         SET status = 'REJECTED',
             reviewed_by = $2,
             review_comment = $3,
             reviewed_at = NOW(),
             updated_at = NOW()
         WHERE request_id = $1`,
        [
          requestId,
          managerId,
          comment,
        ],
      );

      return {
        request_id: requestId,
        status: 'REJECTED' as const,
      };
    });

    res.status(200).json({
      message: 'Movement request rejected. Stock was not changed.',
      ...result,
    });
  } catch (error) {
    sendControllerError(res, error);
  }
}

/**
 * POST /api/approvals/:id/cancel
 * The original requester or a Manager can cancel a pending request.
 */
export async function cancelMovementRequest(
  req: RoleAuthenticatedRequest,
  res: Response,
): Promise<void> {
  const userId = getUserId(req);

  if (!userId) {
    res.status(401).json({
      error: 'Authentication required.',
    });
    return;
  }

  try {
    const requestId = parseRequestId(req.params.id);
    const body = (req.body ?? {}) as ApprovalActionBody;

    let comment: string | null = null;

    if (body.comment !== undefined) {
      if (
        typeof body.comment !== 'string' ||
        body.comment.trim().length > 2000
      ) {
        throw new ApprovalRequestError(
          400,
          'The cancellation comment must be a string of at most 2000 characters.',
        );
      }

      comment = body.comment.trim() || null;
    }

    const result = await withTransaction(async (client) => {
      const request = await lockPendingRequest(
        client,
        requestId,
      );

      const isManager = req.resolvedRole === 'Manager';
      const isRequester = request.requested_by === userId;

      if (!isManager && !isRequester) {
        throw new ApprovalRequestError(
          403,
          'You can only cancel your own pending requests.',
        );
      }

      await client.query(
        `UPDATE public.movement_requests
         SET status = 'CANCELLED',
             review_comment = $2,
             updated_at = NOW()
         WHERE request_id = $1`,
        [
          requestId,
          comment,
        ],
      );

      return {
        request_id: requestId,
        status: 'CANCELLED' as const,
      };
    });

    res.status(200).json({
      message: 'Movement request cancelled. Stock was not changed.',
      ...result,
    });
  } catch (error) {
    sendControllerError(res, error);
  }
}

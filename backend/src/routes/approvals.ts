
import { Router } from 'express';

import { requireSession } from '../middleware/requireSession';
import { customRequireRole } from '../middleware/customRequireRole';

import {
  getApprovals,
  getMyApprovalRequests,
  approveMovementRequest,
  rejectMovementRequest,
  cancelMovementRequest,
} from '../controllers/approvalsController';

const router = Router();

router.use(requireSession);

// Requesters can check their own approval request statuses.
router.get(
  '/mine',
  customRequireRole('Manager', 'Inventory Staff'),
  getMyApprovalRequests,
);

// Only Managers can view the approval inbox.
router.get(
  '/',
  customRequireRole('Manager'),
  getApprovals,
);

// Only Managers can approve or reject requests.
router.post(
  '/:id/approve',
  customRequireRole('Manager'),
  approveMovementRequest,
);

router.post(
  '/:id/reject',
  customRequireRole('Manager'),
  rejectMovementRequest,
);

// Managers and Inventory Staff can cancel requests,
// but the controller checks ownership for non-Managers.
router.post(
  '/:id/cancel',
  customRequireRole('Manager', 'Inventory Staff'),
  cancelMovementRequest,
);

export default router;

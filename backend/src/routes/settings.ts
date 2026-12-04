
import { Router } from 'express';

import { requireSession } from '../middleware/requireSession';
import { customRequireRole } from '../middleware/customRequireRole';

import {
  getMovementApprovalThresholds,
  updateMovementApprovalThresholds,
} from '../controllers/settingsController';

const router = Router();

router.use(requireSession);
router.use(customRequireRole('Manager'));

router.get(
  '/thresholds',
  getMovementApprovalThresholds,
);

router.put(
  '/thresholds',
  updateMovementApprovalThresholds,
);

export default router;

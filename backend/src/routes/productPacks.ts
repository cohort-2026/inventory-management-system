import { Router } from 'express';
import { requireSession } from '../middleware/requireSession';
import { customRequireRole } from '../middleware/customRequireRole';
import {
  listProductPacks,
  createProductPack,
  setProductPackActive,
  previewPackConversion,
} from '../controllers/productPacksController';

const router = Router();
router.use(requireSession);
router.get('/', customRequireRole('Manager', 'Inventory Staff', 'Viewer'), listProductPacks);
router.post('/convert', customRequireRole('Manager', 'Inventory Staff', 'Viewer'), previewPackConversion);
router.post('/', customRequireRole('Manager'), createProductPack);
router.patch('/:id', customRequireRole('Manager'), setProductPackActive);
export default router;

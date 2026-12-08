
import { Router } from 'express';

import { requireSession } from '../middleware/requireSession';
import { customRequireRole } from '../middleware/customRequireRole';

import {
  createImport,
  getImport,
  commitImport,
  downloadImportTemplate,
} from '../controllers/importsController';

const router = Router();

router.use(requireSession);
router.use(customRequireRole('Manager'));

router.get('/templates/:type', downloadImportTemplate);
router.post('/', createImport);
router.get('/:id', getImport);
router.post('/:id/commit', commitImport);

export default router;

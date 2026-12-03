
import { Router } from 'express';
import { requireSession } from '../middleware/requireSession';
import { customRequireRole } from '../middleware/customRequireRole';

import {
  listSupplierProducts,
  listProductSuppliers,
  createSupplierProduct,
  updateSupplierProduct,
  deleteSupplierProduct,
} from '../controllers/supplierProductsController';

const router = Router();

const read = customRequireRole('Manager', 'Inventory Staff', 'Viewer');
const manager = customRequireRole('Manager');

router.use(requireSession);

router.get('/', read, listSupplierProducts);
router.get('/product/:productId', read, listProductSuppliers);

router.post('/', manager, createSupplierProduct);
router.patch('/:id', manager, updateSupplierProduct);
router.delete('/:id', manager, deleteSupplierProduct);

export default router;

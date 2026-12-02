import { Router } from 'express';
import { createReceiptForPurchaseOrder } from '../controllers/receivingController';
import { requireSession } from '../middleware/requireSession';
import { customRequireRole } from '../middleware/customRequireRole';
import {
  listPurchaseOrders, getPurchaseOrder, createPurchaseOrder, replacePurchaseOrderLines,
  sendPurchaseOrder, closePurchaseOrder, cancelPurchaseOrder, listPurchaseOrderReceipts,
} from '../controllers/purchaseOrdersController';

const router = Router();
router.use(requireSession);
const read = customRequireRole('Manager', 'Inventory Staff', 'Viewer');
const edit = customRequireRole('Manager', 'Inventory Staff');
const manager = customRequireRole('Manager');
router.get('/', read, listPurchaseOrders);
router.post('/', edit, createPurchaseOrder);
router.get('/:id', read, getPurchaseOrder);
router.put('/:id/lines', edit, replacePurchaseOrderLines);
router.post('/:id/send', manager, sendPurchaseOrder);
router.get('/:id/receipts', read, listPurchaseOrderReceipts);
router.post('/:id/receipts', edit, createReceiptForPurchaseOrder);
router.post('/:id/close', manager, closePurchaseOrder);
router.post('/:id/cancel', manager, cancelPurchaseOrder);
// PO-linked GRN posting is performed through POST /api/receipts/:id/post.
export default router;

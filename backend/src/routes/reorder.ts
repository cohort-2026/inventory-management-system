
import { Router } from 'express';
import { dbPool } from '../db/pool';
import { requireSession } from '../middleware/requireSession';
import { customRequireRole } from '../middleware/customRequireRole';

const router = Router();

const canRead = [
  requireSession,
  customRequireRole('Manager', 'Inventory Staff', 'Viewer'),
];

// F12-E: Read-only outstanding PO units for one product, grouped by destination.
// Only issued orders are on-order; draft and terminal orders do not contribute.
router.get('/on-order', ...canRead, async (req, res) => {
  const productId = req.query.product_id;

  if (
    typeof productId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(productId)
  ) {
    return res.status(400).json({ error: 'Valid product_id required.' });
  }

  try {
    const product = await dbPool.query(
      'SELECT product_id FROM public.products WHERE product_id = $1',
      [productId],
    );

    if (product.rowCount === 0) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    const result = await dbPool.query(
      `
      WITH received AS (
        SELECT
          grl.purchase_order_line_id,
          SUM(grl.received_packs * grl.units_per_pack)::numeric AS received_base
        FROM public.goods_receipt_lines grl
        JOIN public.goods_receipts gr
          ON gr.receipt_id = grl.receipt_id
        WHERE gr.status = 'posted'
          AND grl.purchase_order_line_id IS NOT NULL
        GROUP BY grl.purchase_order_line_id
      )
      SELECT
        po.location_id,
        l.name AS location_name,
        SUM(
          GREATEST(pol.ordered_base_quantity - COALESCE(r.received_base, 0), 0)
        )::numeric AS on_order
      FROM public.purchase_order_lines pol
      JOIN public.purchase_orders po
        ON po.purchase_order_id = pol.purchase_order_id
      JOIN public.locations l
        ON l.location_id = po.location_id
      LEFT JOIN received r
        ON r.purchase_order_line_id = pol.purchase_order_line_id
      WHERE pol.product_id = $1
        AND po.status IN ('SENT', 'PARTIAL')
      GROUP BY po.location_id, l.name
      HAVING SUM(
        GREATEST(pol.ordered_base_quantity - COALESCE(r.received_base, 0), 0)
      ) > 0
      ORDER BY l.name
      `,
      [productId],
    );

    return res.json({
      product_id: productId,
      locations: result.rows,
    });
  } catch (error) {
    console.error('Failed to load on-order stock:', error);
    return res.status(500).json({
      error: 'Failed to load on-order stock.',
    });
  }
});

// GET /api/reorder
// Optional query parameter: ?location_id=<UUID>
router.get('/', ...canRead, async (req, res) => {
  try {
    const locationId = req.query.location_id;

    if (
      locationId !== undefined &&
      (
        typeof locationId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(locationId)
      )
    ) {
      return res.status(400).json({
        error: 'Invalid location_id.',
      });
    }

    const result = await dbPool.query(
      `
      WITH stock AS (
        SELECT
          product_id,
          location_id,
          SUM(quantity)::numeric AS on_hand
        FROM public.inventory
        GROUP BY product_id, location_id
      ),
      received AS (
        SELECT
          grl.purchase_order_line_id,
          SUM(grl.received_packs * grl.units_per_pack)::numeric AS received_base
        FROM public.goods_receipt_lines grl
        JOIN public.goods_receipts gr
          ON gr.receipt_id = grl.receipt_id
        WHERE gr.status = 'posted'
          AND grl.purchase_order_line_id IS NOT NULL
        GROUP BY grl.purchase_order_line_id
      ),
      on_order AS (
        SELECT
          pol.product_id,
          po.location_id,
          SUM(
            GREATEST(pol.ordered_base_quantity - COALESCE(r.received_base, 0), 0)
          )::numeric AS on_order
        FROM public.purchase_order_lines pol
        JOIN public.purchase_orders po
          ON po.purchase_order_id = pol.purchase_order_id
        LEFT JOIN received r
          ON r.purchase_order_line_id = pol.purchase_order_line_id
        WHERE po.status IN ('SENT', 'PARTIAL')
        GROUP BY pol.product_id, po.location_id
      ),
      levels AS (
        SELECT
          p.product_id,
          p.name AS product_name,
          p.sku,
          l.location_id,
          l.name AS location_name,
          COALESCE(rr.min_quantity, p.reorder_level, 0)::numeric AS min_quantity,
          COALESCE(rr.max_quantity, p.reorder_level, 0)::numeric AS max_quantity,
          COALESCE(s.on_hand, 0)::numeric AS on_hand,
          COALESCE(oo.on_order, 0)::numeric AS on_order
        FROM public.products p
        CROSS JOIN public.locations l
        LEFT JOIN public.reorder_rules rr
          ON rr.product_id = p.product_id
          AND rr.location_id = l.location_id
        LEFT JOIN stock s
          ON s.product_id = p.product_id
          AND s.location_id = l.location_id
        LEFT JOIN on_order oo
          ON oo.product_id = p.product_id
          AND oo.location_id = l.location_id
        WHERE l.status = 'active'
      )
      SELECT
        target.product_id,
        target.product_name,
        target.sku,
        target.location_id,
        target.location_name,
        target.on_hand,
        target.on_order,
        target.min_quantity,
        target.max_quantity,
        GREATEST(
          CEIL(target.max_quantity - target.on_hand - target.on_order),
          0
        )::numeric AS recommended_quantity,

        source.location_id AS source_location_id,
        source.location_name AS source_location_name,
        source.on_hand AS source_on_hand,
        source.available_quantity AS source_available_quantity,

        preferred_supplier.supplier_id AS preferred_supplier_id,
        preferred_supplier.supplier_name AS preferred_supplier_name,
        preferred_supplier.supplier_sku,
        preferred_supplier.pack_qty,
        preferred_supplier.last_price,
        preferred_supplier.lead_time_days,

        CASE
          WHEN source.location_id IS NOT NULL
            THEN 'Location transfer'
          WHEN preferred_supplier.supplier_id IS NOT NULL
            THEN 'Supplier: ' || preferred_supplier.supplier_name
          ELSE 'Supplier required'
        END AS suggested_source

      FROM levels target

      LEFT JOIN LATERAL (
        SELECT
          candidate.location_id,
          candidate.location_name,
          candidate.on_hand,
          (candidate.on_hand - candidate.min_quantity)::numeric
            AS available_quantity
        FROM levels candidate
        WHERE candidate.product_id = target.product_id
          AND candidate.location_id <> target.location_id
          AND candidate.on_hand > candidate.min_quantity
          AND (
            target.max_quantity - target.on_hand - target.on_order
          ) > 0
          AND (
            candidate.on_hand - candidate.min_quantity
          ) >= GREATEST(
            CEIL(target.max_quantity - target.on_hand - target.on_order),
            0
          )
        ORDER BY
          (candidate.on_hand - candidate.min_quantity) DESC
        LIMIT 1
      ) source ON TRUE

      LEFT JOIN LATERAL (
        SELECT
          sp.supplier_id,
          s.name AS supplier_name,
          sp.supplier_sku,
          sp.pack_qty,
          sp.last_price,
          sp.lead_time_days
        FROM public.supplier_products sp
        JOIN public.suppliers s
          ON s.supplier_id = sp.supplier_id
        WHERE sp.product_id = target.product_id
          AND sp.preferred = TRUE
          AND s.status = 'active'
        LIMIT 1
      ) preferred_supplier ON TRUE

      WHERE target.on_hand < target.min_quantity
        AND target.max_quantity > target.on_hand
        AND ($1::uuid IS NULL OR target.location_id = $1::uuid)

      ORDER BY
        target.location_name ASC,
        target.product_name ASC
      `,
      [locationId ?? null],
    );

    return res.json({
      count: result.rows.length,
      reorder_items: result.rows,
    });
  } catch (error) {
    console.error('Error fetching replenishment list:', error);

    return res.status(500).json({
      error: 'Failed to fetch replenishment list.',
    });
  }
});

export default router;

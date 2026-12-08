
import { Router } from 'express';

import { dbPool } from '../db/pool';
import { withTransaction } from '../db/withTransaction';
import { requireSession } from '../middleware/requireSession';
import { customRequireRole } from '../middleware/customRequireRole';

const router = Router();

type LocationRow = {
  location_id: string;
  name: string;
  code: string;
  description: string | null;
  address: string | null;
  status: 'active' | 'inactive';
  type: 'warehouse' | 'shop' | 'virtual';
  created_at: Date;
  updated_at: Date;
};

// GET /api/locations
router.get(
  '/',
  requireSession,
  customRequireRole('Manager', 'Inventory Staff', 'Viewer'),
  async (req, res): Promise<void> => {
    // Only the optional "search" parameter is supported.
    const queryKeys = Object.keys(req.query);

    if (queryKeys.some((key) => key !== 'search')) {
      res.status(400).json({
        error: 'Unknown query parameter.',
      });
      return;
    }

    const rawSearch = req.query.search;

    if (
      rawSearch !== undefined &&
      typeof rawSearch !== 'string'
    ) {
      res.status(400).json({
        error: 'search must be a single string value.',
      });
      return;
    }

    const search = rawSearch?.trim() ?? '';

    if (search.length > 200) {
      res.status(400).json({
        error: 'search must not exceed 200 characters.',
      });
      return;
    }

    try {
      const result = await dbPool.query<LocationRow>(
        `
          SELECT
            location_id,
            name,
            code,
            description,
            address,
            status,
            type,
            created_at,
            updated_at
          FROM public.locations
          WHERE
            $1::text = ''
            OR STRPOS(
              LOWER(name),
              LOWER($1::text)
            ) > 0
          ORDER BY
            name ASC,
            location_id ASC
        `,
        [search],
      );

      res.status(200).json({
        items: result.rows,
      });
    } catch (error) {
      console.error(
        'List locations failed:',
        error instanceof Error
          ? error.message
          : error,
      );

      res.status(500).json({
        error: 'Unable to retrieve locations.',
      });
    }
  },
);


// POST /api/locations
router.post(
  '/',
  requireSession,
  customRequireRole('Manager'),
  async (req, res): Promise<void> => {
    const body: unknown = req.body;

    // Validate that the request body is an object.
    if (
      body === null ||
      typeof body !== 'object' ||
      Array.isArray(body)
    ) {
      res.status(400).json({
        error: 'Request body must be a JSON object.',
      });
      return;
    }

    const data = body as Record<string, unknown>;

    // Only these properties are accepted.
    const allowedFields = [
      'code',
      'name',
      'description',
      'address',
      'status',
      'type',
    ];

    const unknownFields = Object.keys(data).filter(
      (key) => !allowedFields.includes(key),
    );

    if (unknownFields.length > 0) {
      res.status(400).json({
        error: `Unknown field(s): ${unknownFields.join(', ')}.`,
      });
      return;
    }

    // Validate required fields.
    if (
      typeof data.code !== 'string' ||
      typeof data.name !== 'string'
    ) {
      res.status(400).json({
        error: 'Location code and name are required and must be strings.',
      });
      return;
    }

    const code = data.code.trim();
    const name = data.name.trim();

    if (!code || !name) {
      res.status(400).json({
        error: 'Location code and name cannot be empty.',
      });
      return;
    }

    // Validate optional text fields.
    if (
      data.description !== undefined &&
      data.description !== null &&
      typeof data.description !== 'string'
    ) {
      res.status(400).json({
        error: 'Description must be a string.',
      });
      return;
    }

    if (
      data.address !== undefined &&
      data.address !== null &&
      typeof data.address !== 'string'
    ) {
      res.status(400).json({
        error: 'Address must be a string.',
      });
      return;
    }

    const description =
      typeof data.description === 'string'
        ? data.description.trim() || null
        : null;

    const address =
      typeof data.address === 'string'
        ? data.address.trim() || null
        : null;

    // Default status to active.
    const status =
      data.status === undefined ? 'active' : data.status;

    if (status !== 'active' && status !== 'inactive') {
      res.status(400).json({
        error: 'Status must be either active or inactive.',
      });
      return;
    }

    const type = data.type === undefined ? 'warehouse' : data.type;
    if (type !== 'warehouse' && type !== 'shop' && type !== 'virtual') {
      res.status(400).json({ error: 'Invalid location type.' });
      return;
    }
    if (code.toUpperCase() === 'SYS-TRANSIT') {
      res.status(409).json({ error: 'The system transit location is reserved.' });
      return;
    }
    if (type === 'virtual') {
      res.status(400).json({ error: 'Virtual transit locations are managed by the system.' });
      return;
    }

    try {
      const result = await dbPool.query<LocationRow>(
        `
          INSERT INTO public.locations (
            code,
            name,
            description,
            address,
            status,
            type
          )
          VALUES ($1, $2, $3, $4, $5, $6)
          RETURNING
            location_id,
            name,
            code,
            description,
            address,
            status,
            type,
            created_at,
            updated_at
        `,
        [
          code,
          name,
          description,
          address,
          status,
          type,
        ],
      );

      res.status(201).json({
        message: 'Location created successfully.',
        item: result.rows[0],
      });
    } catch (error: unknown) {
      // PostgreSQL unique constraint violation.
      if (
        error !== null &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === '23505'
      ) {
        res.status(409).json({
          error: 'A location with this code already exists.',
        });
        return;
      }

      console.error(
        'Create location failed:',
        error instanceof Error ? error.message : error,
      );

      res.status(500).json({
        error: 'Unable to create location.',
      });
    }
  },
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EDITABLE = new Set(['code', 'name', 'description', 'address', 'type']);

function parsePatch(value: unknown): Record<string, string | null> | string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Expected a JSON object.';
  const body = value as Record<string, unknown>;
  if (!Object.keys(body).length || Object.keys(body).some(key => !EDITABLE.has(key))) return 'Invalid or empty location update.';
  const patch: Record<string, string | null> = {};
  for (const [key, raw] of Object.entries(body)) {
    if ((key === 'description' || key === 'address') && raw === null) { patch[key] = null; continue; }
    if (typeof raw !== 'string') return `${key} must be a string.`;
    const trimmed = raw.trim();
    if (['code', 'name', 'type'].includes(key) && !trimmed) return `${key} cannot be empty.`;
    if (trimmed.length > (key === 'description' || key === 'address' ? 2000 : 120)) return `${key} is too long.`;
    if (key === 'type' && !['warehouse', 'shop'].includes(trimmed)) return 'Only warehouse and shop are administratively editable types.';
    patch[key] = trimmed || null;
  }
  return patch;
}

// PUT /api/locations/:id — never mutate the F9 transit location.
router.put('/:id', requireSession, customRequireRole('Manager'), async (req, res): Promise<void> => {
  if (typeof req.params.id !== 'string' || !UUID_RE.test(req.params.id)) {
    res.status(400).json({ error: 'Invalid location ID.' });
    return;
  }
  const patch = parsePatch(req.body);
  if (typeof patch === 'string') { res.status(400).json({ error: patch }); return; }
  try {
    const row = await withTransaction(async client => {
      const existing = await client.query<LocationRow>('SELECT * FROM public.locations WHERE location_id=$1 FOR UPDATE', [req.params.id]);
      const old = existing.rows[0];
      if (!old) return null;
      if (old.code === 'SYS-TRANSIT' || old.type === 'virtual') throw new Error('F16_TRANSIT');
      const code = patch.code ?? old.code;
      if (code.toUpperCase() === 'SYS-TRANSIT') throw new Error('F16_TRANSIT');
      const cols = Object.keys(patch);
      const values = cols.map(c => patch[c]);
      const updated = await client.query<LocationRow>(
        `UPDATE public.locations SET ${cols.map((c, i) => `${c}=$${i + 1}`).join(', ')} WHERE location_id=$${cols.length + 1} RETURNING *`,
        [...values, req.params.id]);
      return updated.rows[0];
    });
    if (!row) { res.status(404).json({ error: 'Location not found.' }); return; }
    res.status(200).json({ item: row });
  } catch (e) {
    const code = (e as { code?: string }).code;
    if ((e as Error).message === 'F16_TRANSIT') { res.status(409).json({ error: 'System virtual transit location is protected.' }); return; }
    if (code === '23505') { res.status(409).json({ error: 'Location code already exists.' }); return; }
    if (code === '23514') { res.status(400).json({ error: 'Location violates a database constraint.' }); return; }
    console.error('F16 location update failed:', e); res.status(500).json({ error: 'Unable to update location.' });
  }
});

// POST /api/locations/:id/deactivate — retains all historical references.
router.post('/:id/deactivate', requireSession, customRequireRole('Manager'), async (req, res): Promise<void> => {
  if (typeof req.params.id !== 'string' || !UUID_RE.test(req.params.id)) {
    res.status(400).json({ error: 'Invalid location ID.' });
    return;
  }
  if (req.body && Object.keys(req.body).length) { res.status(400).json({ error: 'Deactivation does not accept a request body.' }); return; }
  try {
    const result = await withTransaction(async client => {
      // Blocks concurrent writes to these tables while checking and changing status.
      // This protects the final check against normal inventory and transfer writes.
      await client.query('LOCK TABLE public.inventory, public.transfers IN SHARE ROW EXCLUSIVE MODE');
      const existing = await client.query<LocationRow>('SELECT * FROM public.locations WHERE location_id=$1 FOR UPDATE', [req.params.id]);
      const row = existing.rows[0];
      if (!row) return { kind: 'missing' };
      if (row.code === 'SYS-TRANSIT' || row.type === 'virtual') return { kind: 'protected' };
      if (row.status === 'inactive') return { kind: 'already' };
      const balance = await client.query<{ quantity: string; has_stock: boolean }>(
        'SELECT COALESCE(SUM(quantity),0)::text AS quantity, COALESCE(SUM(quantity),0) > 0 AS has_stock FROM public.inventory WHERE location_id=$1', [req.params.id]);
      if (balance.rows[0]?.has_stock) return { kind: 'stock', quantity: balance.rows[0]?.quantity };
      const transfers = await client.query(`SELECT 1 FROM public.transfers WHERE (from_location_id=$1 OR to_location_id=$1) AND status IN ('DRAFT','IN_TRANSIT') LIMIT 1`, [req.params.id]);
      if (transfers.rowCount) return { kind: 'transfers' };
      // Do not deactivate a site used by draft receiving, counts or open purchasing.
      const receipts = await client.query(`SELECT 1 FROM public.goods_receipts WHERE location_id=$1 AND status='draft' LIMIT 1`, [req.params.id]);
      if (receipts.rowCount) return { kind: 'receipts' };
      const orders = await client.query(`SELECT 1 FROM public.purchase_orders WHERE location_id=$1 AND status IN ('DRAFT','SENT','PARTIAL') LIMIT 1`, [req.params.id]);
      if (orders.rowCount) return { kind: 'orders' };
      const counts = await client.query(`SELECT 1 FROM public.inventory_counts WHERE location_id=$1 AND status IN ('open','DRAFT','IN_PROGRESS','SUBMITTED') LIMIT 1`, [req.params.id]);
      if (counts.rowCount) return { kind: 'counts' };
      const updated = await client.query<LocationRow>(`UPDATE public.locations SET status='inactive' WHERE location_id=$1 RETURNING *`, [req.params.id]);
      return { kind: 'success', item: updated.rows[0] };
    });
    if (result.kind === 'missing') { res.status(404).json({ error: 'Location not found.' }); return; }
    if (result.kind === 'already') { res.status(409).json({ error: 'Location already inactive.' }); return; }
    if (result.kind === 'protected') { res.status(409).json({ error: 'System transit location cannot be deactivated.' }); return; }
    if (result.kind !== 'success') {
      const messages: Record<string,string> = {
        stock: 'Relocate all stock using stock transfers before deactivating this location.',
        transfers: 'Complete or cancel outstanding transfers before deactivation.',
        receipts: 'Complete or cancel draft goods receipts before deactivation.',
        orders: 'Complete or cancel open purchase orders before deactivation.',
        counts: 'Complete or cancel active stock counts before deactivation.',
      };
      res.status(409).json({ error: messages[result.kind] ?? 'Location has outstanding dependencies.', reason: result.kind });
      return;
    }
    res.status(200).json({ item: result.item, message: 'Location deactivated.' });
  } catch (e) { console.error('F16 location deactivation failed:', e); res.status(500).json({ error: 'Unable to deactivate location.' }); }
});

export default router;

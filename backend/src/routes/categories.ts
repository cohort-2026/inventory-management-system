import { Router } from 'express';

import { dbPool } from '../db/pool';
import { withTransaction } from '../db/withTransaction';
import { requireSession } from '../middleware/requireSession';
import { customRequireRole } from '../middleware/customRequireRole';

const router = Router();

type CategoryRow = {
  category_id: string;
  name: string;
  status: 'active' | 'inactive';
  description: string | null;
};

// GET /api/categories
router.get(
  '/',
  requireSession,
  // Read access. Add any other role that uses the product screens.
  customRequireRole('Manager', 'Inventory Staff', 'Viewer'),
  async (_req, res): Promise<void> => {
    try {
      const result = await dbPool.query<CategoryRow>(
        `
          SELECT
            category_id,
            name,
            status,
            description
          FROM public.categories
          ORDER BY name ASC, category_id ASC
        `,
      );

      // An empty table returns 200 with an empty list.
      res.status(200).json({
        items: result.rows,
      });
    } catch (error) {
      console.error(
        'List categories failed:',
        error instanceof Error ? error.message : error,
      );

      res.status(500).json({
        error: 'Unable to load categories.',
      });
    }
  },
);


const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parseCategory(body: unknown, partial: boolean): { name?: string; description?: string | null } | string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'Expected a JSON object.';
  const data = body as Record<string, unknown>;
  const keys = Object.keys(data);
  if (!keys.length || keys.some(k => !['name', 'description'].includes(k))) return 'Invalid category fields.';
  if (!partial && !keys.includes('name')) return 'Category name is required.';
  const parsed: { name?: string; description?: string | null } = {};
  if ('name' in data) {
    if (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 120) return 'Category name must contain 1–120 characters.';
    parsed.name = data.name.trim();
  }
  if ('description' in data) {
    if (data.description !== null && typeof data.description !== 'string') return 'Description must be a string or null.';
    if (typeof data.description === 'string' && data.description.length > 2000) return 'Description is too long.';
    parsed.description = typeof data.description === 'string' ? data.description.trim() || null : null;
  }
  return parsed;
}
function categoryError(res: import('express').Response, err: unknown) {
  if ((err as { code?: string }).code === '23505') { res.status(409).json({ error: 'Category name already exists.' }); return; }
  console.error('F16 category mutation failed:', err);
  res.status(500).json({ error: 'Unable to save category.' });
}
router.post('/', requireSession, customRequireRole('Manager'), async (req, res): Promise<void> => {
  const data = parseCategory(req.body, false);
  if (typeof data === 'string') { res.status(400).json({ error: data }); return; }
  try {
    const result = await dbPool.query<CategoryRow>(
      `INSERT INTO public.categories(name,description,status) VALUES($1,$2,'active') RETURNING *`,
      [data.name, data.description ?? null]);
    res.status(201).json({ item: result.rows[0] });
  } catch (err) { categoryError(res, err); }
});
router.put('/:id', requireSession, customRequireRole('Manager'), async (req, res): Promise<void> => {
  if (typeof req.params.id !== 'string' || !UUID_RE.test(req.params.id)) {
    res.status(400).json({ error: 'Invalid category ID.' });
    return;
  }

  const patch = parseCategory(req.body, true);
  if (typeof patch === 'string') { res.status(400).json({ error: patch }); return; }
  try {
    const changed = await withTransaction(async client => {
      const existing = await client.query('SELECT 1 FROM public.categories WHERE category_id=$1 FOR UPDATE', [req.params.id]);
      if (!existing.rowCount) return null;
      const keys = Object.keys(patch);
      const result = await client.query<CategoryRow>(`UPDATE public.categories SET ${keys.map((k,i)=>`${k}=$${i+1}`).join(', ')} WHERE category_id=$${keys.length+1} RETURNING *`, [...keys.map(k => (patch as Record<string,unknown>)[k]), req.params.id]);
      return result.rows[0];
    });
    if (!changed) { res.status(404).json({ error: 'Category not found.' }); return; }
    res.status(200).json({ item: changed });
  } catch (err) { categoryError(res, err); }
});
router.post('/:id/archive', requireSession, customRequireRole('Manager'), async (req, res): Promise<void> => {
  if (typeof req.params.id !== 'string' || !UUID_RE.test(req.params.id)) {
    res.status(400).json({ error: 'Invalid category ID.' });
    return;
  }
  if (req.body && Object.keys(req.body).length) { res.status(400).json({ error: 'Unexpected body.' }); return; }
  try {
    const result = await dbPool.query<CategoryRow>(`UPDATE public.categories SET status='inactive' WHERE category_id=$1 AND status='active' RETURNING *`, [req.params.id]);
    if (result.rows[0]) { res.status(200).json({ item: result.rows[0] }); return; }
    const check = await dbPool.query('SELECT 1 FROM public.categories WHERE category_id=$1', [req.params.id]);
    res.status(check.rowCount ? 409 : 404).json({ error: check.rowCount ? 'Category is already archived.' : 'Category not found.' });
  } catch (err) { categoryError(res, err); }
});
router.post('/:id/reactivate', requireSession, customRequireRole('Manager'), async (req, res): Promise<void> => {
  if (typeof req.params.id !== 'string' || !UUID_RE.test(req.params.id)) {
    res.status(400).json({ error: 'Invalid category ID.' });
    return;
  }
  if (req.body && Object.keys(req.body).length) { res.status(400).json({ error: 'Unexpected body.' }); return; }
  try {
    const result = await dbPool.query<CategoryRow>(`UPDATE public.categories SET status='active' WHERE category_id=$1 AND status='inactive' RETURNING *`, [req.params.id]);
    if (result.rows[0]) { res.status(200).json({ item: result.rows[0] }); return; }
    const check = await dbPool.query('SELECT 1 FROM public.categories WHERE category_id=$1', [req.params.id]);
    res.status(check.rowCount ? 409 : 404).json({ error: check.rowCount ? 'Category is already active.' : 'Category not found.' });
  } catch (err) { categoryError(res, err); }
});

export default router;
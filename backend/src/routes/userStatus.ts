import { Router, type Request, type Response } from 'express';
import { withTransaction } from '../db/withTransaction';
import { requireSession, type SessionAuthenticatedRequest } from '../middleware/requireSession';
import { customRequireRole } from '../middleware/customRequireRole';

const router = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class UserStatusError extends Error {
  constructor(public readonly statusCode: number, message: string) { super(message); }
}

type TargetRow = { id: string; status: string; role_name: string };
type UpdatedUser = { id: string; email: string; status: string; roleName: string; homeLocationId: string | null };

// Match the existing custom-auth JSON/origin safeguards. No query-string credentials.
function verifyMutation(req: Request, res: Response, next: () => void): void {
  const origin = req.get('origin');
  const frontendOrigin = process.env.FRONTEND_URL ?? 'http://localhost:5173';
  if (origin && origin !== frontendOrigin) {
    res.status(403).json({ error: 'Request origin not allowed.' });
    return;
  }
  if (!req.is('application/json')) {
    res.status(415).json({ error: 'Application/json required.' });
    return;
  }
  next();
}

router.patch(
  '/:id/status',
  requireSession,
  customRequireRole('Manager'),
  verifyMutation,
  async (req: SessionAuthenticatedRequest, res): Promise<void> => {
    const id = req.params.id;
    if (typeof id !== 'string' || !UUID.test(id)) {
      res.status(400).json({ error: 'A valid user ID is required.' });
      return;
    }
    const payload: unknown = req.body;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
        Object.keys(payload).length !== 1 || !Object.prototype.hasOwnProperty.call(payload, 'status')) {
      res.status(400).json({ error: 'Only status is permitted.' });
      return;
    }
    const status = (payload as { status: unknown }).status;
    if (status !== 'active' && status !== 'inactive') {
      res.status(400).json({ error: 'Status must be active or inactive.' });
      return;
    }
    const actorId = req.authenticatedUser?.id;
    if (!actorId) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (actorId === id && status === 'inactive') {
      res.status(409).json({ error: 'You cannot deactivate your own account.' });
      return;
    }

    try {
      const user = await withTransaction(async client => {
        // Same manager-role serialization lock as adminRoutes.ts /:id/role.
        await client.query('SELECT pg_advisory_xact_lock(71243, 1201)');

        // Recheck authorization in the transaction after acquiring the lock.
        const actor = await client.query<{ role_name: string }>(`
          SELECT r.name AS role_name FROM public.users u
          JOIN public.roles r ON r.role_id = u.role_id
          WHERE u.user_id = $1 AND u.status = 'active'
          FOR UPDATE OF u`, [actorId]);
        if (actor.rows[0]?.role_name !== 'Manager') {
          throw new UserStatusError(403, 'Manager permission is required.');
        }

        const result = await client.query<TargetRow>(`
          SELECT u.user_id AS id, u.status, r.name AS role_name
          FROM public.users u JOIN public.roles r ON r.role_id = u.role_id
          WHERE u.user_id = $1 FOR UPDATE OF u`, [id]);
        const target = result.rows[0];
        if (!target) throw new UserStatusError(404, 'User not found.');
        if (target.status === status) {
          throw new UserStatusError(409, `Account is already ${status}.`);
        }
        if (status === 'active' && target.role_name === 'Inventory Staff') {
          const location = await client.query(`
            SELECT 1 FROM public.users u
            JOIN public.locations l ON l.location_id = u.home_location_id
            WHERE u.user_id = $1 AND l.status = 'active'`, [id]);
          if (!location.rowCount) {
            throw new UserStatusError(409, 'Inventory Staff requires an active home location before reactivation.');
          }
        }
        if (status === 'inactive' && target.role_name === 'Manager') {
          const managers = await client.query<{ total: string }>(`
            SELECT COUNT(*)::text AS total FROM public.users u
            JOIN public.roles r ON r.role_id = u.role_id
            WHERE u.status = 'active' AND r.name = 'Manager'`);
          if (Number(managers.rows[0]?.total ?? 0) <= 1) {
            throw new UserStatusError(409, 'The last active Manager cannot be deactivated.');
          }
        }

        const updated = await client.query<UpdatedUser>(`
          UPDATE public.users u SET status = $2
          FROM public.roles r
          WHERE u.user_id = $1 AND r.role_id = u.role_id
          RETURNING u.user_id AS id, u.email, u.status, r.name AS "roleName",
                    u.home_location_id AS "homeLocationId"`, [id, status]);

        // Revoke on BOTH transitions: old cookies cannot regain access on reactivation.
        await client.query(`
          UPDATE public.auth_sessions SET revoked_at = now()
          WHERE user_id = $1 AND revoked_at IS NULL`, [id]);
        await client.query(`
          INSERT INTO public.user_access_events (event_type, actor_user_id, target_user_id)
          VALUES ($1, $2, $3)`, [status === 'inactive' ? 'USER_DEACTIVATED' : 'USER_REACTIVATED', actorId, id]);
        const row = updated.rows[0];
        if (!row) throw new Error('Account status update returned no user.');
        return row;
      });
      res.status(200).json({ user });
    } catch (error) {
      if (error instanceof UserStatusError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      console.error('F15 account status change failed:', error instanceof Error ? error.message : error);
      res.status(503).json({ error: 'Unable to update account status.' });
    }
  },
);

export default router;

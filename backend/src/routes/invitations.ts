import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { requireSession, type SessionAuthenticatedRequest } from '../middleware/requireSession';
import { customRequireRole } from '../middleware/customRequireRole';
import {
  InvitationError, listInvitations, issueInvitation, resendInvitation,
  revokeInvitation, inspectInvitation, acceptInvitation,
} from '../auth/invitationService';

const admin = Router();
const publicRouter = Router();
const throttle = (limit: number) => rateLimit({ windowMs: 15 * 60 * 1000, limit,
  standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many requests. Please try again later.' } });

function sendError(res: Response, error: unknown): void {
  if (error instanceof InvitationError) { res.status(error.statusCode).json({ error: error.message }); return; }
  if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
    res.status(409).json({ error: 'Account or invitation already exists.' }); return;
  }
  console.error('F15 invitation operation failed:', error instanceof Error ? error.message : 'Unknown');
  res.status(503).json({ error: 'Invitation service temporarily unavailable.' });
}
function jsonOnly(req: Request, res: Response, next: () => void): void {
  const origin = req.get('origin');
  const allowed = process.env.FRONTEND_URL ?? 'http://localhost:5173';
  if (origin && origin !== allowed) { res.status(403).json({ error: 'Origin not permitted.' }); return; }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !req.is('application/json')) {
    res.status(415).json({ error: 'JSON required.' }); return;
  }
  next();
}
function body(req: Request): Record<string, unknown> {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw new InvitationError(400, 'JSON object required.');
  return req.body as Record<string, unknown>;
}
admin.use(jsonOnly, requireSession, customRequireRole('Manager'));
admin.get('/', async (req, res) => {
  try {
    const status = req.query.status;
    if (status !== undefined && typeof status !== 'string') throw new InvitationError(400, 'Invalid status filter.');
    res.json({ items: await listInvitations(status) });
  } catch (error) { sendError(res, error); }
});
admin.post('/', throttle(10), async (req: SessionAuthenticatedRequest, res) => {
  try {
    const result = await issueInvitation(req.authenticatedUser!.id, body(req));
    res.status(201).json(result);
  } catch (error) { sendError(res, error); }
});
admin.post('/:id/resend', throttle(10), async (req: SessionAuthenticatedRequest, res) => {
  try { res.json(await resendInvitation(req.authenticatedUser!.id, String(req.params.id))); }
  catch (error) { sendError(res, error); }
});
admin.post('/:id/revoke', throttle(10), async (req: SessionAuthenticatedRequest, res) => {
  try { const input = body(req); await revokeInvitation(req.authenticatedUser!.id, String(req.params.id), input.reason); res.json({ message: 'Invitation revoked.' }); }
  catch (error) { sendError(res, error); }
});
publicRouter.use(jsonOnly);
publicRouter.post('/inspect', throttle(20), async (req, res) => {
  try { res.json(await inspectInvitation(body(req).token)); }
  catch (error) { sendError(res, error); }
});
publicRouter.post('/accept', throttle(10), async (req, res) => {
  try { res.status(201).json(await acceptInvitation(body(req))); }
  catch (error) { sendError(res, error); }
});
export { admin as adminInvitationRoutes, publicRouter as publicInvitationRoutes };

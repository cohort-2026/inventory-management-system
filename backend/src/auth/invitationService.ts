import { createHash, randomBytes } from 'node:crypto';
import { dbPool } from '../db/pool';
import { withTransaction } from '../db/withTransaction';
import { hashPassword } from './passwordService';
import { sendTransactionalEmail } from '../email/mailService';

const TTL_HOURS = 48;
const MAX_RESENDS = 5;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class InvitationError extends Error {
  constructor(public readonly statusCode: number, message: string) { super(message); }
}
function digest(token: string): Buffer { return createHash('sha256').update(token, 'utf8').digest(); }
function normalizedEmail(value: unknown): string {
  if (typeof value !== 'string') throw new InvitationError(400, 'Valid email is required.');
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) throw new InvitationError(400, 'Valid email is required.');
  return email;
}
function uuid(value: unknown, label: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new InvitationError(400, `Valid ${label} is required.`);
  return value;
}
function parseAssignment(data: Record<string, unknown>): { email: string; roleId: string; homeLocationId: string | null } {
  return {
    email: normalizedEmail(data.email),
    roleId: uuid(data.roleId, 'roleId'),
    homeLocationId: data.homeLocationId === null || data.homeLocationId === undefined || data.homeLocationId === ''
      ? null : uuid(data.homeLocationId, 'homeLocationId'),
  };
}

type InvitationRow = {
  invitation_id: string; email: string; role_id: string; home_location_id: string | null;
  expires_at: Date; accepted_at: Date | null; revoked_at: Date | null;
  resend_count: number; delivery_status: string;
};

async function validateAssignment(client: import('pg').PoolClient, roleId: string, locationId: string | null): Promise<void> {
  const role = await client.query<{ name: string }>(
    `SELECT name FROM public.roles WHERE role_id = $1 AND name IN ('Manager','Inventory Staff','Viewer')`, [roleId]
  );
  if (!role.rows[0]) throw new InvitationError(404, 'Role not found.');
  if (role.rows[0].name === 'Inventory Staff' && !locationId) {
    throw new InvitationError(400, 'Inventory Staff requires a home location.');
  }
  if (locationId) {
    const location = await client.query('SELECT 1 FROM public.locations WHERE location_id = $1 AND status = $2', [locationId, 'active']);
    if (!location.rowCount) throw new InvitationError(404, 'Active home location not found.');
  }
}

function invitationUrl(token: string): string {
  const base = process.env.FRONTEND_URL ?? 'http://localhost:5173';
  const url = new URL('/accept-invitation', base);
  // Fragment keeps the token out of normal HTTP request logs and Referer headers.
  url.hash = new URLSearchParams({ token }).toString();
  return url.toString();
}
async function deliver(invitationId: string, email: string, token: string): Promise<'SENT' | 'FAILED'> {
  // Never record or return raw token. Delivery is deliberately separate from DB creation.
  try {
    await sendTransactionalEmail(email, 'Invitation to Inventory Management System', [
      'You have been invited to Inventory Management System.', '',
      'Set your password using this link:', invitationUrl(token), '',
      'This link expires in 48 hours. If you were not expecting this invitation, ignore this email.',
    ].join('\n'));
    await dbPool.query(`UPDATE public.user_invitations SET delivery_status = 'SENT', sent_at = now(), last_delivery_error = NULL, last_send_attempt_at = now(), send_attempt_count = send_attempt_count + 1 WHERE invitation_id = $1`, [invitationId]);
    return 'SENT';
  } catch (error) {
    console.error('Invitation email delivery failed:', error instanceof Error ? error.message : 'Unknown SMTP error');
    await dbPool.query(`UPDATE public.user_invitations SET delivery_status = 'FAILED', last_delivery_error = 'Email delivery unsuccessful', last_send_attempt_at = now(), send_attempt_count = send_attempt_count + 1 WHERE invitation_id = $1`, [invitationId]);
    await dbPool.query(`INSERT INTO public.user_access_events (event_type, invitation_id, detail) VALUES ('INVITATION_DELIVERY_FAILED', $1, 'SMTP delivery unsuccessful')`, [invitationId]);
    return 'FAILED';
  }
}

export async function listInvitations(status?: string) {
  if (status && !['pending', 'accepted', 'expired', 'revoked'].includes(status)) throw new InvitationError(400, 'Invalid status filter.');
  const result = await dbPool.query(`
    SELECT i.invitation_id AS "invitationId", i.email, i.role_id AS "roleId", r.name AS "roleName",
           i.home_location_id AS "homeLocationId", l.name AS "homeLocationName",
           i.created_at AS "createdAt", i.expires_at AS "expiresAt", i.accepted_at AS "acceptedAt",
           i.revoked_at AS "revokedAt", i.delivery_status AS "deliveryStatus", i.resend_count AS "resendCount",
           CASE WHEN i.accepted_at IS NOT NULL THEN 'accepted' WHEN i.revoked_at IS NOT NULL THEN 'revoked'
                WHEN i.expires_at <= now() THEN 'expired' ELSE 'pending' END AS status
    FROM public.user_invitations i JOIN public.roles r ON r.role_id = i.role_id
    LEFT JOIN public.locations l ON l.location_id = i.home_location_id
    WHERE ($1::text IS NULL OR $1 = CASE WHEN i.accepted_at IS NOT NULL THEN 'accepted'
      WHEN i.revoked_at IS NOT NULL THEN 'revoked' WHEN i.expires_at <= now() THEN 'expired' ELSE 'pending' END)
    ORDER BY i.created_at DESC, i.invitation_id DESC LIMIT 200`, [status ?? null]);
  return result.rows;
}


export async function issueInvitation(actorId: string, payload: Record<string, unknown>) {
  const { email, roleId, homeLocationId } = parseAssignment(payload);
  const token = randomBytes(32).toString('hex');

  const created = await withTransaction(async client => {
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 1515))',
      [email]
    );

    await validateAssignment(client, roleId, homeLocationId);

    if ((await client.query(
      'SELECT 1 FROM public.users WHERE lower(email) = $1',
      [email]
    )).rowCount) {
      throw new InvitationError(409, 'An account with this email already exists.');
    }

    if ((await client.query(
      `SELECT 1 FROM public.user_invitations
       WHERE email = $1
       AND accepted_at IS NULL
       AND revoked_at IS NULL
       AND expires_at > now()`,
      [email]
    )).rowCount) {
      throw new InvitationError(409, 'An active invitation already exists for this email.');
    }

    const result = await client.query<{
      invitation_id: string;
      expires_at: Date;
    }>(
      `INSERT INTO public.user_invitations
       (email, role_id, home_location_id, token_hash, expires_at, issued_by)
       VALUES ($1,$2,$3,$4,now() + interval '48 hours',$5)
       RETURNING invitation_id, expires_at`,
      [email, roleId, homeLocationId, digest(token), actorId]
    );

    const row = result.rows[0];

    if (!row) {
      throw new Error('Failed to create invitation.');
    }

    await client.query(
      `INSERT INTO public.user_access_events
       (event_type, actor_user_id, invitation_id)
       VALUES ('INVITATION_ISSUED',$1,$2)`,
      [actorId, row.invitation_id]
    );

    return row;
  });

  if (!created) {
    throw new Error('Failed to create invitation.');
  }

  const deliveryStatus = await deliver(
    created.invitation_id,
    email,
    token
  );

  return {
    invitationId: created.invitation_id,
    email,
    roleId,
    homeLocationId,
    expiresAt: created.expires_at,
    deliveryStatus
  };
}


export async function resendInvitation(actorId: string, id: string) {
  uuid(id, 'invitation ID');
  const token = randomBytes(32).toString('hex');
  const updated = await withTransaction(async client => {
    const result = await client.query<InvitationRow>(`SELECT * FROM public.user_invitations WHERE invitation_id = $1 FOR UPDATE`, [id]);
    const row = result.rows[0];
    if (!row) throw new InvitationError(404, 'Invitation not found.');
    if (row.accepted_at || row.revoked_at) throw new InvitationError(409, 'Invitation is already finalized.');
    if (row.resend_count >= MAX_RESENDS) throw new InvitationError(409, 'Resend limit reached. Revoke and issue a new invitation.');
    if ((await client.query('SELECT 1 FROM public.users WHERE lower(email)=$1', [row.email])).rowCount) throw new InvitationError(409, 'An account with this email already exists.');
    await validateAssignment(client, row.role_id, row.home_location_id);
    await client.query(`UPDATE public.user_invitations SET token_hash=$1, expires_at=now()+interval '48 hours',
      resend_count=resend_count+1, delivery_status='PENDING', sent_at=NULL, last_delivery_error=NULL WHERE invitation_id=$2`, [digest(token), id]);
    await client.query(`INSERT INTO public.user_access_events (event_type,actor_user_id,invitation_id) VALUES ('INVITATION_RESENT',$1,$2)`, [actorId,id]);
    return row.email;
  });
  const deliveryStatus = await deliver(id, updated, token);
  return { invitationId: id, deliveryStatus };
}

export async function revokeInvitation(actorId: string, id: string, reason: unknown) {
  uuid(id, 'invitation ID');
  if (reason !== undefined && (typeof reason !== 'string' || reason.trim().length > 1000)) throw new InvitationError(400, 'Invalid revoke reason.');
  await withTransaction(async client => {
    const result = await client.query<InvitationRow>('SELECT * FROM public.user_invitations WHERE invitation_id=$1 FOR UPDATE', [id]);
    const row = result.rows[0];
    if (!row) throw new InvitationError(404, 'Invitation not found.');
    if (row.accepted_at || row.revoked_at) throw new InvitationError(409, 'Invitation is already finalized.');
    await client.query('UPDATE public.user_invitations SET revoked_at=now(), revoked_by=$1, revoke_reason=$2 WHERE invitation_id=$3', [actorId, typeof reason === 'string' ? reason.trim() || null : null, id]);
    await client.query(`INSERT INTO public.user_access_events (event_type,actor_user_id,invitation_id,detail) VALUES ('INVITATION_REVOKED',$1,$2,$3)`, [actorId,id,typeof reason === 'string' ? reason.trim() || null : null]);
  });
}

export async function inspectInvitation(token: unknown) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) throw new InvitationError(400, 'Invitation is invalid or expired.');
  const result = await dbPool.query<{ email: string; role_name: string; home_location_name: string | null; expires_at: Date }>(`
    SELECT i.email, r.name AS role_name, l.name AS home_location_name, i.expires_at
    FROM public.user_invitations i JOIN public.roles r ON r.role_id = i.role_id
    LEFT JOIN public.locations l ON l.location_id = i.home_location_id
    WHERE i.token_hash=$1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>now()`, [digest(token)]);
  if (!result.rows[0]) throw new InvitationError(400, 'Invitation is invalid or expired.');
  return { email: result.rows[0].email, roleName: result.rows[0].role_name,
    homeLocationName: result.rows[0].home_location_name, expiresAt: result.rows[0].expires_at };
}

export async function acceptInvitation(payload: Record<string, unknown>) {
  const { token, firstName, lastName, password } = payload;
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) throw new InvitationError(400, 'Invitation is invalid or expired.');
  if (typeof firstName !== 'string' || !firstName.trim() || firstName.trim().length > 100 ||
      typeof lastName !== 'string' || !lastName.trim() || lastName.trim().length > 100) {
    throw new InvitationError(400, 'First and last names are required (maximum 100 characters each).');
  }
  if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password, 'utf8') > 1024) {
    throw new InvitationError(400, 'Password must contain at least eight characters.');
  }
  const passwordHash = await hashPassword(password);
  return withTransaction(async client => {
    const result = await client.query<InvitationRow>(`SELECT * FROM public.user_invitations WHERE token_hash = $1 FOR UPDATE`, [digest(token)]);
    const invite = result.rows[0];
    if (!invite || invite.accepted_at || invite.revoked_at || invite.expires_at <= new Date()) {
      throw new InvitationError(400, 'Invitation is invalid or expired.');
    }
    // Coordinate with issuance using the same normalized email advisory lock.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1515))', [invite.email]);
    await validateAssignment(client, invite.role_id, invite.home_location_id);
    if ((await client.query('SELECT 1 FROM public.users WHERE lower(email)=$1', [invite.email])).rowCount) {
      throw new InvitationError(409, 'An account with this email already exists.');
    }
    const users = await client.query<{ user_id: string }>(`
      INSERT INTO public.users (email, role_id, home_location_id, first_name, last_name, status)
      VALUES ($1,$2,$3,$4,$5,'active') RETURNING user_id`,
      [invite.email, invite.role_id, invite.home_location_id, firstName.trim(), lastName.trim()]);
    
    const createdUser = users.rows[0];
    if (!createdUser) {
      throw new Error('Failed to create user account.');
    }
    const userId = createdUser.user_id;

    await client.query(`INSERT INTO public.user_credentials (user_id, password_hash, email_verified_at)
      VALUES ($1,$2,now())`, [userId,passwordHash]);
    await client.query(`UPDATE public.user_invitations SET accepted_at=now(), accepted_user_id=$1 WHERE invitation_id=$2`, [userId,invite.invitation_id]);
    await client.query(`INSERT INTO public.user_access_events (event_type,target_user_id,invitation_id)
      VALUES ('INVITATION_ACCEPTED',$1,$2)`, [userId,invite.invitation_id]);
    return { message: 'Account activated. You can now sign in.' };
  });
}

/** F15. Uses existing cookie-based authentication for Manager endpoints. */
const base = (import.meta.env.VITE_API_URL ?? 'http://localhost:5000').replace(/\/+$/, '');
export type InvitationStatus = 'pending' | 'accepted' | 'expired' | 'revoked';
export type Invitation = {
  invitationId: string; email: string; roleId: string; roleName: string;
  homeLocationId: string | null; homeLocationName: string | null;
  createdAt: string; expiresAt: string; acceptedAt: string | null;
  revokedAt: string | null; deliveryStatus: string; resendCount: number;
  status: InvitationStatus;
};
export type InvitationInspection = { email: string; roleName: string; homeLocationName: string | null; expiresAt: string };

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    ...init, credentials: 'include', cache: 'no-store',
    headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    let message = `Request failed (HTTP ${response.status}).`;
    if (body && typeof body === 'object') {
      const detail = body as { error?: unknown; message?: unknown };
      if (typeof detail.error === 'string') message = detail.error;
      else if (typeof detail.message === 'string') message = detail.message;
    }
    throw new Error(message);
  }
  return body as T;
}
export const listInvitations = () => request<{ items: Invitation[] }>('/api/admin/invitations');
export const issueInvitation = (payload: { email: string; roleId: string; homeLocationId: string | null }) =>
  request<{ invitationId: string; deliveryStatus: string }>('/api/admin/invitations', { method: 'POST', body: JSON.stringify(payload) });
export const resendInvitation = (id: string) =>
  request<{ invitationId: string; deliveryStatus: string }>(`/api/admin/invitations/${encodeURIComponent(id)}/resend`, { method: 'POST', body: '{}' });
export const revokeInvitation = (id: string, reason: string) =>
  request<{ message: string }>(`/api/admin/invitations/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: JSON.stringify({ reason }) });
export const setAccountStatus = (id: string, status: 'active' | 'inactive') =>
  request<{ user: { id: string; email: string; status: string; roleName: string; homeLocationId: string | null } }>(`/api/admin/users/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
export const inspectInvitation = (token: string) =>
  request<InvitationInspection>('/api/invitations/inspect', { method: 'POST', body: JSON.stringify({ token }) });
export const acceptInvitation = (data: { token: string; firstName: string; lastName: string; password: string }) =>
  request<{ message: string }>('/api/invitations/accept', { method: 'POST', body: JSON.stringify(data) });

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  issueInvitation, listInvitations, resendInvitation, revokeInvitation,
  type Invitation, type InvitationStatus,
} from '../services/invitationsApi';

type Role = { roleId: string; name: 'Manager' | 'Inventory Staff' | 'Viewer' };
type Location = { location_id: string; name: string; status: string };
export default function InvitationManagement({ roles, locations }: { roles: Role[]; locations: Location[] }) {
  const [items, setItems] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [filter, setFilter] = useState<InvitationStatus | 'all'>('all');

  const refresh = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const response = await listInvitations();
      if (!Array.isArray(response.items)) throw new Error('Invalid invitation response.');
      setItems(response.items);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Unable to load invitations.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || busyId) return;
    const selected = roles.find(r => r.roleId === roleId);
    if (!selected) { setError('Select a valid role.'); return; }
    if (selected.name === 'Inventory Staff' && !locationId) { setError('Inventory Staff must have an active home warehouse.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await issueInvitation({ email: email.trim(), roleId, homeLocationId: locationId || null });
      setEmail(''); setRoleId(''); setLocationId('');
      setNotice(result.deliveryStatus === 'SENT' ? 'Invitation issued and emailed.' : 'Invitation created, but delivery failed. Check SMTP settings before resending.');
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Unable to send invitation.'); }
    finally { setBusy(false); }
  }

  async function takeAction(inv: Invitation, action: 'resend' | 'revoke') {
    if (busy || busyId) return;
    if (action === 'revoke' && !window.confirm(`Revoke the invitation for ${inv.email}?`)) return;
    setBusyId(inv.invitationId); setError(''); setNotice('');
    try {
      if (action === 'resend') {
        const result = await resendInvitation(inv.invitationId);
        setNotice(result.deliveryStatus === 'SENT' ? `Invitation resent to ${inv.email}.` : `Token rotated, but email delivery to ${inv.email} failed.`);
      } else {
        await revokeInvitation(inv.invitationId, 'Revoked by Manager');
        setNotice(`Invitation revoked for ${inv.email}.`);
      }
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Invitation action failed.'); }
    finally { setBusyId(null); }
  }
  const visible = items.filter(inv => filter === 'all' || inv.status === filter);
  return <section className="settings-section f15-section" aria-labelledby="f15-invite-heading" id="invitations">
    <div className="settings-section-heading"><div><p className="settings-eyebrow">F15 · ACCOUNT ONBOARDING</p><h2 id="f15-invite-heading">Staff invitations</h2><p>Invite colleagues with a role and home warehouse. Invitations expire after 48 hours.</p></div><span className="settings-live-label">Manager only</span></div>
    <div className="card"><div className="card-header"><h3 className="card-title">Issue invitation</h3></div><div className="card-body">
      <form onSubmit={(event) => void issue(event)} className="f15-invite-form">
        <div className="field"><label htmlFor="f15-invite-email" className="field-label">Email address</label><input id="f15-invite-email" className="field-input" type="email" autoComplete="off" required maxLength={254} value={email} disabled={busy || !!busyId} onChange={e => setEmail(e.target.value)} placeholder="person@example.com"/></div>
        <div className="field"><label htmlFor="f15-invite-role" className="field-label">Assigned role</label><select id="f15-invite-role" className="field-select" required value={roleId} disabled={busy || !!busyId} onChange={e => { setRoleId(e.target.value); setLocationId(''); }}><option value="">Choose role</option>{roles.map(role => <option key={role.roleId} value={role.roleId}>{role.name}</option>)}</select></div>
        <div className="field"><label htmlFor="f15-invite-location" className="field-label">Home warehouse {roles.find(r => r.roleId === roleId)?.name === 'Inventory Staff' ? '(required)' : '(optional)'}</label><select id="f15-invite-location" className="field-select" required={roles.find(r => r.roleId === roleId)?.name === 'Inventory Staff'} value={locationId} disabled={busy || !!busyId} onChange={e => setLocationId(e.target.value)}><option value="">No warehouse selected</option>{locations.map(l => <option key={l.location_id} value={l.location_id}>{l.name}</option>)}</select></div>
        <button className="btn btn-primary" type="submit" disabled={busy || !!busyId || roles.length === 0}>{busy ? 'Issuing…' : 'Send invitation'}</button>
      </form>
      {notice && <p className="f15-message f15-message--success" role="status">{notice}</p>}
      {error && <p className="f15-message f15-message--error" role="alert">{error}</p>}
    </div></div>
    <div className="card f15-list-card"><div className="card-header"><h3 className="card-title">Invitation history</h3><button type="button" className="btn btn-secondary btn-sm" onClick={() => void refresh()} disabled={loading || busy || !!busyId}>Refresh</button></div><div className="card-body">
      <div className="f15-list-tools"><label htmlFor="f15-status-filter" className="field-label">Filter status</label><select id="f15-status-filter" className="field-select" value={filter} onChange={e => setFilter(e.target.value as InvitationStatus | 'all')}><option value="all">All invitations</option><option value="pending">Pending</option><option value="accepted">Accepted</option><option value="expired">Expired</option><option value="revoked">Revoked</option></select><span className="field-hint">{visible.length} shown</span></div>
      {loading ? <p role="status" className="table-empty">Loading invitations…</p> : error && items.length === 0 ? <div role="alert"><p>{error}</p><button className="btn btn-secondary" onClick={() => void refresh()} type="button">Retry</button></div> : items.length === 0 ? <p className="table-empty">No invitations have been issued.</p> : visible.length === 0 ? <p className="table-empty">No invitations match this filter.</p> : <div className="table-wrap"><table className="data-table"><thead><tr><th>Email</th><th>Role</th><th>Warehouse</th><th>Status</th><th>Delivery</th><th>Expires</th><th>Actions</th></tr></thead><tbody>{visible.map(inv => <tr key={inv.invitationId}><td>{inv.email}</td><td>{inv.roleName}</td><td>{inv.homeLocationName ?? '—'}</td><td><span className={`f15-status f15-status--${inv.status}`}>{inv.status}</span></td><td>{inv.deliveryStatus}</td><td>{new Date(inv.expiresAt).toLocaleString()}</td><td><div className="f15-row-actions">{inv.status === 'pending' || inv.status === 'expired' ? <><button className="btn btn-secondary btn-sm" type="button" disabled={busy || !!busyId} onClick={() => void takeAction(inv, 'resend')}>{busyId === inv.invitationId ? 'Working…' : 'Resend'}</button><button className="btn btn-danger btn-sm" type="button" disabled={busy || !!busyId} onClick={() => void takeAction(inv, 'revoke')}>Revoke</button></> : <span className="field-hint">Finalized</span>}</div></td></tr>)}</tbody></table></div>}
    </div></div>
  </section>;
}

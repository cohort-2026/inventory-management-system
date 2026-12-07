import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { acceptInvitation, inspectInvitation, type InvitationInspection } from '../services/invitationsApi';

const tokenPattern = /^[a-f0-9]{64}$/;

export default function AcceptInvitationPage() {
  // The token is intentionally in the fragment, not the server-visible URL query.
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '');
  const [invitation, setInvitation] = useState<InvitationInspection | null>(null);
  const [checking, setChecking] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [complete, setComplete] = useState(false);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');

  useEffect(() => {
    // Remove the secret from the address bar/history without changing the route.
    if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    let active = true;
    if (!tokenPattern.test(token)) {
      setError('This invitation link is invalid or incomplete. Request a new invitation from your Manager.');
      setChecking(false);
      return;
    }
    void inspectInvitation(token).then((info) => {
      if (active) setInvitation(info);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Cannot verify invitation.');
    }).finally(() => {
      if (active) setChecking(false);
    });
    return () => { active = false; };
  }, [token]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (working || !invitation) return;
    setError('');
    if (!firstName.trim() || !lastName.trim()) { setError('First and last names are required.'); return; }
    if (password.length < 8) { setError('Password must contain at least eight characters.'); return; }
    if (password !== confirmation) { setError('Passwords do not match.'); return; }
    setWorking(true);
    try {
      await acceptInvitation({ token, firstName: firstName.trim(), lastName: lastName.trim(), password });
      setPassword(''); setConfirmation(''); setComplete(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to accept invitation.');
    } finally { setWorking(false); }
  }

  return <main className="auth-page f15-accept-page">
    <section className="auth-card f15-accept-card" aria-labelledby="f15-accept-title">
      <div className="auth-brand"><span className="auth-brand-mark" aria-hidden="true" /><strong>Inventory Management System</strong></div>
      <h1 id="f15-accept-title" className="page-title">{complete ? 'Account activated' : 'Accept your invitation'}</h1>
      {checking ? <p role="status" className="page-subtitle">Verifying invitation…</p>
        : complete ? <div role="status" className="f15-message f15-message--success"><p>Your account is active. You can sign in with your new password.</p><Link className="btn btn-primary" to="/login">Go to sign in</Link></div>
        : !invitation ? <div className="f15-message f15-message--error" role="alert"><p>{error}</p><Link to="/login">Back to sign in</Link></div>
        : <>
          <p className="page-subtitle">Create your password to access your assigned workspace.</p>
          <dl className="f15-invite-summary">
            <div><dt>Email</dt><dd>{invitation.email}</dd></div>
            <div><dt>Role</dt><dd>{invitation.roleName}</dd></div>
            <div><dt>Home warehouse</dt><dd>{invitation.homeLocationName ?? 'Not assigned'}</dd></div>
            <div><dt>Expires</dt><dd>{new Date(invitation.expiresAt).toLocaleString()}</dd></div>
          </dl>
          <form onSubmit={(event) => void submit(event)}>
            <div className="field"><label htmlFor="f15-first" className="field-label">First name</label><input id="f15-first" autoComplete="given-name" className="field-input" maxLength={100} required value={firstName} disabled={working} onChange={e => setFirstName(e.target.value)}/></div>
            <div className="field"><label htmlFor="f15-last" className="field-label">Last name</label><input id="f15-last" autoComplete="family-name" className="field-input" maxLength={100} required value={lastName} disabled={working} onChange={e => setLastName(e.target.value)}/></div>
            <div className="field"><label htmlFor="f15-password" className="field-label">Password (minimum 8 characters)</label><input id="f15-password" type="password" autoComplete="new-password" className="field-input" minLength={8} required value={password} disabled={working} onChange={e => setPassword(e.target.value)}/></div>
            <div className="field"><label htmlFor="f15-confirm" className="field-label">Confirm password</label><input id="f15-confirm" type="password" autoComplete="new-password" className="field-input" minLength={8} required value={confirmation} disabled={working} onChange={e => setConfirmation(e.target.value)}/></div>
            {error && <p className="f15-message f15-message--error" role="alert">{error}</p>}
            <button type="submit" className="btn btn-primary auth-submit" disabled={working}>{working ? 'Activating…' : 'Activate account'}</button>
          </form>
          <p className="auth-link"><Link to="/login">Already activated? Sign in</Link></p>
        </>}
    </section>
  </main>;
}

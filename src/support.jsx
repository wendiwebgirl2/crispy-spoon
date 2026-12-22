import React from 'react'
import { api } from './api.js'
import { Icon, fmtStamp } from './shared.jsx'

// "Contact support", shown at the top of every dashboard and portal page.
// Report an issue, then follow it until it is resolved. Admins and managers
// see and work every issue; everyone else sees their own (enforced server-side
// in voicecast routes/support.js).

const STATUS = {
  open:        { label: 'Open',           cls: 'err' },
  in_progress: { label: 'In progress',    cls: 'warn' },
  waiting:     { label: 'Waiting on reply', cls: 'training' },
  resolved:    { label: 'Resolved',       cls: 'ok' },
};
const StatusBadge = ({ s }) => <span className={'badge ' + (STATUS[s] || STATUS.open).cls}><span className="dot" />{(STATUS[s] || STATUS.open).label}</span>;
const inp = { background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', padding: '8px 10px', width: '100%', boxSizing: 'border-box', font: 'inherit', fontSize: 13.5 };

export function SupportButton({ page, clientId }) {
  const [open, setOpen] = React.useState(false);
  const [count, setCount] = React.useState(0);
  const refresh = React.useCallback(() => { api.supportOpenCount().then((r) => setCount(r.open || 0)).catch(() => {}); }, []);
  React.useEffect(() => {
    refresh();
    const t = setInterval(refresh, 60000);
    return () => clearInterval(t);
  }, [refresh]);
  return (
    <>
      <button className="btn sm" style={{ flex: 'none', whiteSpace: 'nowrap' }} onClick={() => setOpen(true)}
        title={count ? `${count} issue${count === 1 ? '' : 's'} not resolved yet` : 'Report an issue or check on one'}>
        <Icon name="chat" size={13} /> Contact support
        {count > 0 && <span className="nav-count" style={{ background: 'var(--accent)', color: '#fff' }}>{count}</span>}
      </button>
      {open && <SupportPanel page={page} clientId={clientId} startTracking={count > 0} onChanged={refresh} onClose={() => { setOpen(false); refresh(); }} />}
    </>
  );
}

function SupportPanel({ page, clientId, startTracking, onChanged, onClose }) {
  const [tab, setTab] = React.useState(startTracking ? 'track' : 'new');
  const [data, setData] = React.useState(null);       // { lead, tickets }
  const [ticket, setTicket] = React.useState(null);   // the issue being viewed
  const [showDone, setShowDone] = React.useState(false);
  const [form, setForm] = React.useState({ subject: '', details: '', urgent: false });
  const [reply, setReply] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');

  const load = React.useCallback(() => api.supportList().then(setData).catch((e) => setErr(e.message || 'Could not load issues.')), []);
  React.useEffect(() => { load(); }, [load]);
  React.useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const run = async (fn) => {
    setBusy(true); setErr('');
    try { const t = await fn(); setTicket(t); load(); onChanged(); return true; }
    catch (e) { setErr(e.message || 'That did not go through. Try again.'); return false; }
    finally { setBusy(false); }
  };
  const submit = async () => {
    if (await run(() => api.supportCreate({ ...form, page, clientId }))) { setForm({ subject: '', details: '', urgent: false }); setTab('track'); }
  };
  const send = async () => { if (await run(() => api.supportReply(ticket.id, reply.trim()))) setReply(''); };

  const tickets = (data && data.tickets) || [];
  const openOnes = tickets.filter((t) => t.status !== 'resolved');
  const shown = showDone ? tickets : openOnes;
  const lead = !!(data && data.lead);
  const go = (t) => { setTab(t); setTicket(null); setErr(''); };

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(20,17,15,0.55)', zIndex: 1000, display: 'grid', placeItems: 'center', padding: 16 }}>
      <div role="dialog" aria-modal="true" aria-label="Contact support" className="card card-pad" onClick={(e) => e.stopPropagation()}
        style={{ width: 'min(640px, 100%)', maxHeight: '88vh', overflowY: 'auto', background: 'var(--surface)', display: 'flex', flexDirection: 'column', gap: 14, textAlign: 'left' }}>
        <div className="row" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600, fontSize: 16, marginRight: 'auto' }}>Contact support</span>
          <button className={'btn sm' + (tab === 'new' ? ' primary' : '')} onClick={() => go('new')}>Report an issue</button>
          <button className={'btn sm' + (tab === 'track' ? ' primary' : '')} onClick={() => go('track')}>{lead ? 'All issues' : 'My issues'} ({openOnes.length})</button>
          <button className="btn sm" onClick={onClose}>Close</button>
        </div>
        {err && <div role="alert" style={{ fontSize: 13, color: 'var(--accent)' }}>{err}</div>}

        {tab === 'new' && (
          <>
            <label className="col" style={{ gap: 5 }}><span className="label">WHAT'S WRONG?</span>
              <input autoFocus maxLength={200} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} placeholder="e.g. Video won't play" style={inp} />
            </label>
            <label className="col" style={{ gap: 5 }}><span className="label">WHAT HAPPENED?</span>
              <textarea rows={6} maxLength={8000} value={form.details} onChange={(e) => setForm({ ...form, details: e.target.value })}
                placeholder="What you were doing, what you expected, and any error message you saw" style={{ ...inp, resize: 'vertical' }} />
            </label>
            <label className="row" style={{ gap: 8, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" checked={form.urgent} onChange={(e) => setForm({ ...form, urgent: e.target.checked })} /> Urgent: I can't work until this is fixed
            </label>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <span className="mono">Sent with the page you're on: {page}</span>
              <button className="btn primary" disabled={busy || !form.subject.trim() || !form.details.trim()} onClick={submit}>{busy ? 'Sending…' : 'Submit issue'}</button>
            </div>
          </>
        )}

        {tab === 'track' && !ticket && (
          <>
            {!data && !err && <div className="mono">Loading…</div>}
            {data && !shown.length && <div style={{ fontSize: 13.5, color: 'var(--text-3)' }}>No open issues.</div>}
            {shown.map((t) => (
              <button key={t.id} className="card" onClick={() => { setErr(''); setReply(''); api.supportGet(t.id).then(setTicket).catch((e) => setErr(e.message)); }}
                style={{ padding: '11px 14px', textAlign: 'left', cursor: 'pointer', color: 'inherit', display: 'flex', flexDirection: 'column', gap: 5 }}>
                <span className="row" style={{ gap: 8, alignItems: 'center', width: '100%' }}>
                  <span className="mono">#{t.id}</span>
                  <span style={{ fontWeight: 600, fontSize: 13.5, flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{t.subject}</span>
                  {!!t.urgent && t.status !== 'resolved' && <span className="badge err">Urgent</span>}
                  <StatusBadge s={t.status} />
                </span>
                <span className="mono">{[lead && t.reporter_name, lead && t.client_name, 'updated ' + fmtStamp(t.updated_at)].filter(Boolean).join(' · ')}</span>
              </button>
            ))}
            {tickets.length > openOnes.length && (
              <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => setShowDone((v) => !v)}>
                {showDone ? 'Hide resolved' : `Show resolved (${tickets.length - openOnes.length})`}
              </button>
            )}
          </>
        )}

        {tab === 'track' && ticket && (
          <>
            <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => setTicket(null)}><Icon name="arrow-l" size={12} /> Back to list</button>
            <div className="row" style={{ gap: 8, alignItems: 'center' }}>
              <span style={{ fontWeight: 600, fontSize: 15, flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>#{ticket.id} {ticket.subject}</span>
              {!!ticket.urgent && <span className="badge err">Urgent</span>}
              <StatusBadge s={ticket.status} />
            </div>
            <div className="mono">{[ticket.reporter_name, ticket.client_name, ticket.page && 'on ' + ticket.page, fmtStamp(ticket.created_at)].filter(Boolean).join(' · ')}</div>
            <div style={{ fontSize: 13.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{ticket.details}</div>
            {lead && ticket.browser && <div className="mono" style={{ overflowWrap: 'anywhere' }}>Browser: {ticket.browser}</div>}
            {ticket.updates.map((u) => (
              <div key={u.id} style={{ borderTop: '1px solid var(--border)', paddingTop: 9, fontSize: 13.5 }}>
                <div className="mono" style={{ marginBottom: 3 }}>{u.author_name} · {fmtStamp(u.created_at)}{u.status ? ` · set to ${(STATUS[u.status] || {}).label}` : ''}</div>
                {u.body && <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{u.body}</div>}
              </div>
            ))}
            <textarea rows={3} maxLength={8000} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Write a reply" aria-label="Reply" style={{ ...inp, resize: 'vertical' }} />
            <div className="row" style={{ gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
              {lead ? (
                <label className="row" style={{ gap: 8, alignItems: 'center', fontSize: 13 }}>Status
                  <select value={ticket.status} disabled={busy} onChange={(e) => run(() => api.supportStatus(ticket.id, e.target.value))} style={{ ...inp, width: 'auto' }}>
                    {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                  </select>
                </label>
              ) : (
                <button className="btn sm" disabled={busy} onClick={() => run(() => api.supportStatus(ticket.id, ticket.status === 'resolved' ? 'open' : 'resolved'))}>
                  {ticket.status === 'resolved' ? 'Reopen: still a problem' : 'Mark resolved'}
                </button>
              )}
              <button className="btn primary sm" disabled={busy || !reply.trim()} onClick={send}>Send reply</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

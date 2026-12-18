import React, { useEffect, useState } from 'react'
import { api } from './api.js'
import { Icon } from './shared.jsx'

// Client lifecycle (admins only): signup baseline, baseline/final report PDF,
// retire (contract ended / contract breach) with the offboarding email, and
// the purge countdown. The server enforces admin + does the deleting.
const fld = {
  background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)',
  borderRadius: 'var(--r-sm)', fontFamily: 'var(--f-mono)', fontSize: 13, padding: '9px 11px',
  boxSizing: 'border-box', width: '100%',
};
const day = (d) => (d ? String(d).slice(0, 10) : '—');
const daysLeft = (d) => { if (!d) return null; const ms = Date.parse(String(d).replace(' ', 'T') + 'Z') - Date.now(); return Math.max(0, Math.ceil(ms / 864e5)); };
const fmtBytes = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round((b || 0) / 1e6)} MB`);

function FollowerInputs({ fields, value, onChange }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 8 }}>
      {fields.map(([k, label]) => (
        <label key={k} className="col" style={{ gap: 4 }}>
          <span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>{label}</span>
          <input inputMode="numeric" value={value[k] ?? ''} onChange={(e) => onChange({ ...value, [k]: e.target.value })} placeholder="optional" style={fld} />
        </label>
      ))}
    </div>
  );
}

function SocialList({ social, onTick, busy }) {
  if (!social) return <div className="mono" style={{ color: 'var(--text-3)', fontSize: 12 }}>Checking Upload-Post…</div>;
  const accts = social.accounts || [];
  return (
    <div className="col" style={{ gap: 6 }}>
      {social.error && <div className="mono" style={{ color: 'var(--accent)', fontSize: 12 }}>{social.error}</div>}
      {!social.profile && <div className="mono" style={{ color: 'var(--text-3)', fontSize: 12 }}>No Upload-Post profile on the Brief, so nothing is connected.</div>}
      {social.profile && !accts.length && !social.error && <div className="mono" style={{ color: 'var(--text-3)', fontSize: 12 }}>No accounts connected on Upload-Post profile "{social.profile}".</div>}
      {accts.map((a) => (
        <div key={a.platform} className="row mono" style={{ gap: 10, alignItems: 'center', fontSize: 12, flexWrap: 'wrap' }}>
          <strong style={{ minWidth: 110 }}>{a.label}</strong>
          <span style={{ color: 'var(--text-2)' }}>{a.name || '—'}{a.handle && a.handle !== a.name ? ` · @${String(a.handle).replace(/^@/, '')}` : ''}</span>
          <span style={{ color: a.connected ? 'var(--accent)' : 'var(--text-4)' }}>
            {a.connected === true ? 'connected to Upload-Post' : a.disconnected_at ? `disconnected ${day(a.disconnected_at)}` : a.connected === false ? 'not connected' : ''}
          </span>
          {onTick && (
            <label className="row" style={{ gap: 6, alignItems: 'center', marginLeft: 'auto' }}>
              <input type="checkbox" checked={!!a.handed_over_at} disabled={busy} onChange={(e) => onTick(a.platform, e.target.checked)} />
              {a.handed_over_at ? `handed over ${day(a.handed_over_at)}${a.handed_over_by ? ` by ${a.handed_over_by}` : ''}` : 'handed over to client'}
            </label>
          )}
        </div>
      ))}
    </div>
  );
}

function RetireModal({ client, info, onClose, onDone }) {
  const [type, setType] = useState('ended');
  const [followers, setFollowers] = useState(info.signup?.followers || {});
  const [email, setEmail] = useState(info.default_email || '');
  const [note, setNote] = useState('');
  const [sendEmail, setSendEmail] = useState(true);
  const [disconnect, setDisconnect] = useState(true);
  const [social, setSocial] = useState(null);
  const [confirmName, setConfirmName] = useState('');
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { api.lifecyclePreview(client.id).then(setPreview).catch((e) => setPreview({ error: e.message })); }, [client.id]);
  useEffect(() => { api.socialHandover(client.id).then(setSocial).catch((e) => setSocial({ error: e.message, accounts: [] })); }, [client.id]);

  const go = async () => {
    setBusy(true); setErr('');
    try {
      const out = await api.retireClient(client.id, { type, followers, email: email.trim(), note: note.trim(), sendEmail, disconnectSocial: disconnect, confirmName });
      onDone(out);
    } catch (e) { setErr(e.message || 'Could not retire.'); } finally { setBusy(false); }
  };
  const rw = preview?.railway;
  return (
    <div onClick={busy ? undefined : onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(20,17,15,0.55)', display: 'grid', placeItems: 'center', padding: 24, zIndex: 200 }}>
      <div onClick={(e) => e.stopPropagation()} className="card card-pad" style={{ width: 'min(640px, 96vw)', maxHeight: '92vh', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="label">Retire client · {client.name}</div>

        <div className="row" style={{ gap: 8 }}>
          {[['ended', 'Contract ended'], ['breach', 'Contract breach']].map(([k, label]) => (
            <button key={k} className={'btn sm' + (type === k ? ' primary' : '')} onClick={() => setType(k)}>{label}</button>
          ))}
        </div>
        <div className="mono" style={{ fontSize: 12, color: 'var(--text-3)', lineHeight: 1.5 }}>
          {type === 'ended'
            ? `The client receives a thank-you email with their final report. Their avatar, voice, recordings and media are deleted after ${info.grace_days} days. You can reactivate the client until then.`
            : `The client receives a termination notice with the breach clause and their final report. The digital avatar and voice model are destroyed NOW. All other media is deleted after ${info.grace_days} days. Use this only if the client's signed agreement contains the breach clause.`}
        </div>
        {type === 'breach' && (
          <div className="mono" style={{ fontSize: 11, color: 'var(--accent)', borderLeft: '3px solid var(--accent)', paddingLeft: 10, lineHeight: 1.5 }}>{info.breach_clause}</div>
        )}

        <div className="label" style={{ marginTop: 4 }}>Numbers today (for the final report)</div>
        <FollowerInputs fields={info.follower_fields} value={followers} onChange={setFollowers} />

        <div className="label" style={{ marginTop: 4 }}>Social accounts</div>
        <SocialList social={social} />
        <label className="row" style={{ gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={disconnect} onChange={(e) => setDisconnect(e.target.checked)} />
          <span className="mono" style={{ fontSize: 12 }}>Disconnect them from Upload-Post now (publishing stops; the pages themselves are not touched)</span>
        </label>
        {type === 'ended' && social?.accounts?.length > 0 && (
          <div className="mono" style={{ fontSize: 11, color: 'var(--text-3)', lineHeight: 1.5 }}>Contract ended: these pages go to the client. The email tells them which accounts will be handed over; transfer each one in its own app, then tick it off in the Social handover list on this panel.</div>
        )}

        <label className="row" style={{ gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} />
          <span className="mono" style={{ fontSize: 12 }}>Send the offboarding email with the report attached</span>
        </label>
        {sendEmail && (
          <>
            <label className="col" style={{ gap: 4 }}>
              <span className="mono" style={{ color: 'var(--text-4)' }}>Client email</span>
              <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="client@example.com" style={fld} />
            </label>
            <label className="col" style={{ gap: 4 }}>
              <span className="mono" style={{ color: 'var(--text-4)' }}>Note to the client (optional)</span>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} style={{ ...fld, resize: 'vertical', fontFamily: 'inherit' }} />
            </label>
          </>
        )}

        <div className="card card-pad" style={{ background: 'var(--surface-2)' }}>
          <div className="label">What will be deleted</div>
          {!preview ? <div className="mono" style={{ color: 'var(--text-3)' }}>Checking…</div> : preview.error ? <div className="mono" style={{ color: 'var(--accent)' }}>{preview.error}</div> : (
            <div className="mono" style={{ fontSize: 12, lineHeight: 1.7 }}>
              {rw ? <>Digital twin(s): {rw.twins} · recordings: {rw.recordings} · rendered videos: {rw.videos}<br /></> : <span style={{ color: 'var(--accent)' }}>Railway check failed: {preview.railway_error}<br /></span>}
              Files on the server: {preview.files} ({fmtBytes(preview.bytes)}) · episodes: {preview.rows?.episodes ?? 0} · casts: {preview.rows?.casts ?? 0} · assets: {preview.rows?.client_assets ?? 0} · voice profiles: {preview.rows?.voice_profiles ?? 0}<br />
              Podcast: RSS feed removed and Transistor episodes unpublished.<br />
              <span style={{ color: 'var(--text-4)' }}>Kept: Brief, scripts, signed contracts, consent records, analytics history and these reports. Scheduled posts go back to draft; portal logins and open invites are switched off.</span>
            </div>
          )}
        </div>

        <label className="col" style={{ gap: 4 }}>
          <span className="mono" style={{ color: 'var(--text-4)' }}>Type <strong>{client.name}</strong> to confirm</span>
          <input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} style={fld} />
        </label>
        {err && <div className="mono" style={{ color: 'var(--accent)' }}>{err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn sm" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn primary sm" onClick={go} disabled={busy || confirmName.trim() !== String(client.name).trim()}>
            {busy ? 'Retiring…' : type === 'breach' ? 'Retire for breach' : 'Retire client'}
          </button>
        </div>
      </div>
    </div>
  );
}

function LifecyclePanel({ client }) {
  const [isAdmin, setIsAdmin] = useState(false);
  const [info, setInfo] = useState(null);
  const [followers, setFollowers] = useState({});
  const [showBaseline, setShowBaseline] = useState(false);
  const [retiring, setRetiring] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [social, setSocial] = useState(null);

  useEffect(() => { api.me().then((m) => setIsAdmin(m && m.role === 'admin')).catch(() => setIsAdmin(false)); }, []);
  const load = () => api.lifecycle(client.id).then((d) => { setInfo(d); setFollowers(d.signup?.followers || {}); }).catch((e) => setErr(e.message));
  useEffect(() => { if (isAdmin) load(); }, [isAdmin, client.id]);
  const retired = info?.status === 'retired';
  const loadSocial = () => api.socialHandover(client.id).then(setSocial).catch((e) => setSocial({ error: e.message, accounts: [] }));
  useEffect(() => { if (isAdmin && retired) loadSocial(); }, [isAdmin, retired, client.id]);
  if (!isAdmin || !info) return null;

  const act = async (fn, ok) => { setBusy(true); setErr(''); setMsg(''); try { const out = await fn(); setMsg(ok(out)); await load(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const saveBaseline = () => act(() => api.saveBaseline(client.id, { followers }), () => { setShowBaseline(false); return 'Signup baseline saved.'; });
  const reactivate = () => { if (window.confirm(`Reactivate ${client.name}? Portal logins come back; scheduled posts stay in draft.`)) act(() => api.reactivateClient(client.id), (o) => `Reactivated.${o.avatar_already_destroyed ? ' The avatar was already destroyed — the client must record again.' : ''}${o.media_already_deleted ? ' Media was already deleted.' : ''}${o.social_disconnected ? ` ${o.social_disconnected} social account(s) were disconnected from Upload-Post; send the client new connect links from the Brief.` : ''}`); };
  const purgeNow = () => {
    const typed = window.prompt(`Delete ALL of ${client.name}'s media now instead of waiting? This cannot be undone.\n\nType the client name to confirm:`);
    if (typed == null) return;
    act(() => api.purgeClientNow(client.id, { confirmName: typed }), (o) => (o.log?.railway_error ? `Server files deleted, but Railway failed: ${o.log.railway_error}. It retries every 6 hours.` : 'All media deleted.'));
  };
  const tick = (platform, done) => act(() => api.markHandedOver(client.id, platform, done), () => (done ? 'Marked as handed over.' : 'Unticked.')).then(loadSocial);
  const disconnectAll = () => {
    if (!window.confirm(`Disconnect all of ${client.name}'s social accounts from Upload-Post? Publishing to them stops. The pages themselves are not changed.`)) return;
    act(() => api.disconnectSocial(client.id), (o) => `${o.disconnected?.length ? `Disconnected: ${o.disconnected.join(', ')}.` : 'Nothing was connected.'}${o.failed?.length ? ` Failed: ${o.failed.map((f) => `${f.platform} (${f.error})`).join('; ')}` : ''}`).then(loadSocial);
  };
  const left = daysLeft(info.purge_after);

  return (
    <div className="card card-pad" style={{ marginBottom: 18, borderColor: retired ? 'var(--accent)' : 'var(--border)' }}>
      <div className="row" style={{ alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div className="label" style={{ margin: 0 }}>CLIENT LIFECYCLE</div>
        <span className="badge" style={retired ? { borderColor: 'var(--accent)', color: 'var(--accent)' } : {}}>
          {retired ? `Retired · ${info.retire_type === 'breach' ? 'breach' : 'contract ended'}` : 'Active'}
        </span>
        <div className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>
          Baseline: {info.signup ? `${day(info.signup.taken_at)}${info.signup.created_by === 'auto' ? ' (auto)' : ''}` : 'none yet'}
        </div>
        <div className="row" style={{ gap: 6, marginLeft: 'auto', flexWrap: 'wrap' }}>
          <a className="btn sm" href={api.lifecycleReportUrl(client.id)} target="_blank" rel="noreferrer"><Icon name="doc" size={13} /> {retired ? 'Final report' : 'Baseline report'}</a>
          {!retired && <button className="btn sm" onClick={() => setShowBaseline((v) => !v)} disabled={busy}>{info.signup ? 'Retake baseline' : 'Take baseline'}</button>}
          {!retired && <button className="btn sm" style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }} onClick={() => setRetiring(true)} disabled={busy}>Retire client</button>}
          {retired && !info.media_purged_at && <button className="btn sm" onClick={reactivate} disabled={busy}>Reactivate</button>}
          {retired && !info.media_purged_at && <button className="btn sm" style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }} onClick={purgeNow} disabled={busy}>Delete media now</button>}
        </div>
      </div>

      {retired && (
        <div className="mono" style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 10, lineHeight: 1.6 }}>
          Retired {day(info.retired_at)}.{' '}
          {info.avatar_purged_at ? `Avatar + voice destroyed ${day(info.avatar_purged_at)}. ` : ''}
          {info.media_purged_at ? `All media deleted ${day(info.media_purged_at)}.` : `Media will be deleted ${day(info.purge_after)}${left !== null ? ` (${left} day${left === 1 ? '' : 's'})` : ''}.`}
          {info.offboard_email_at ? ` Offboarding email sent to ${info.offboard_email_to} on ${day(info.offboard_email_at)}.` : ' No offboarding email was sent.'}
        </div>
      )}

      {retired && (
        <div className="col" style={{ gap: 8, marginTop: 14 }}>
          <div className="row" style={{ alignItems: 'center', gap: 10 }}>
            <div className="label" style={{ margin: 0 }}>SOCIAL HANDOVER</div>
            {social?.accounts?.some((a) => a.connected) && <button className="btn sm" style={{ marginLeft: 'auto' }} onClick={disconnectAll} disabled={busy}>Disconnect from Upload-Post</button>}
          </div>
          <div className="mono" style={{ fontSize: 11, color: 'var(--text-3)', lineHeight: 1.5 }}>
            {info.retire_type === 'breach'
              ? 'Contract breach: these accounts stay with cue:creative. Disconnect them from Upload-Post so nothing more is published.'
              : 'Transfer each page to the client in its own app (Facebook/Instagram: Meta Business Suite page access; YouTube: channel permissions), then tick it here.'}
          </div>
          <SocialList social={social} onTick={info.retire_type === 'breach' ? null : tick} busy={busy} />
        </div>
      )}

      {showBaseline && !retired && (
        <div className="col" style={{ gap: 10, marginTop: 12 }}>
          <div className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>Production, audience and Brief numbers are captured automatically. Add the client's starting follower counts so the final report can show growth.</div>
          <FollowerInputs fields={info.follower_fields} value={followers} onChange={setFollowers} />
          <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn primary sm" onClick={saveBaseline} disabled={busy}>{busy ? 'Saving…' : 'Save baseline'}</button></div>
        </div>
      )}

      {msg && <div className="mono" style={{ marginTop: 10, color: 'var(--text-2)' }}>{msg}</div>}
      {err && <div className="mono" style={{ marginTop: 10, color: 'var(--accent)' }}>{err}</div>}
      {retiring && (
        <RetireModal client={client} info={info} onClose={() => setRetiring(false)} onDone={async (o) => {
          setRetiring(false);
          setMsg(`Retired.${o.email?.sent_to ? ` Email sent to ${o.email.sent_to}.` : o.email?.error ? ` Email failed: ${o.email.error}` : ''}${o.drafted_posts ? ` ${o.drafted_posts} scheduled post(s) moved to draft.` : ''}${o.social?.disconnected?.length ? ` Disconnected from Upload-Post: ${o.social.disconnected.join(', ')}.` : ''}${o.social?.failed?.length ? ` Disconnect failed: ${o.social.failed.map((f) => f.platform).join(', ')}.` : ''}${o.social_error ? ` Social: ${o.social_error}` : ''}${o.avatar_purge?.railway_error ? ` Avatar destroy failed on Railway (${o.avatar_purge.railway_error}) — it retries with the media purge.` : ''}`);
          await load();
        }} />
      )}
    </div>
  );
}

export { LifecyclePanel }

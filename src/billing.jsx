import React, { useState, useEffect } from 'react'
import { Icon } from './shared.jsx'
import { api } from './api.js'

// Billing — running per-client AI costs bucketed by provider, this month's
// cost against each client's cost tier, the tier settings and the rate sheet.
// Pricing and tiers are worked out on the backend (lib/pricing.js,
// lib/costTiers.js); only admins can change tiers or rates.
const COLS = [
  { k: 'heygen', label: 'HeyGen / Hedra' },
  { k: 'claude', label: 'Claude' },
  { k: 'openai', label: 'OpenAI' },
  { k: 'elevenlabs', label: 'ElevenLabs' },
  { k: 'aicheck', label: 'AI Visibility' },
];
const money = (n) => '$' + (Number(n) || 0).toFixed(2);
const inputStyle = { padding: 6, borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', font: 'inherit', fontSize: 12 };

export function BillingView({ me }) {
  const isAdmin = !!(me && me.role === 'admin');
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(null);

  const load = () => {
    const q = [];
    if (from) q.push('from=' + from);
    if (to) q.push('to=' + to);
    api.billingOverview(q.length ? '?' + q.join('&') : '')
      .then((d) => { setData(d); setErr(''); })
      .catch((e) => setErr(e.message || 'Could not load billing.'));
  };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps

  const changeTier = async (c, body) => {
    setBusy(c.id);
    try { await api.setClientTier(c.id, body); load(); }
    catch (e) { alert(e.message || 'Could not save.'); }
    finally { setBusy(null); }
  };

  const clients = (data?.clients || []).filter((c) => c.lifecycle !== 'retired' || c.total > 0);
  const grand = clients.reduce((a, c) => a + (c.total || 0), 0);
  const tiersOn = !!data?.tiers?.enabled;
  const base = data?.tiers?.base || null;

  return (
    <div className="v-pad fade-in" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="card card-pad">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div className="label">AI COSTS · BY CLIENT · BY PROVIDER</div>
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={inputStyle} />
            <span className="mono" style={{ color: 'var(--text-4)' }}>to</span>
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={inputStyle} />
            <button className="btn sm" onClick={load}>Apply</button>
          </div>
        </div>
        {err && <div className="mono" style={{ color: 'var(--accent)', marginTop: 8 }}>{err}</div>}
        {!data && !err && <div className="mono" style={{ color: 'var(--text-4)', marginTop: 8 }}>Loading…</div>}
        {data && (
          <div style={{ overflowX: 'auto', marginTop: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr>
                  <th style={thStyle}>Client</th>
                  {COLS.map((c) => <th key={c.k} style={{ ...thStyle, textAlign: 'right' }}>{c.label}</th>)}
                  <th style={{ ...thStyle, textAlign: 'right' }}>Total</th>
                  <th style={{ ...thStyle, textAlign: 'right' }}>Billable</th>
                  <th style={{ ...thStyle, textAlign: 'right' }}>{data.month} so far</th>
                  <th style={thStyle}>Tier</th>
                  <th style={thStyle}>When over</th>
                  <th style={thStyle}></th>
                </tr>
              </thead>
              <tbody>
                {clients.map((c) => {
                  const t = c.tier || {};
                  const overColor = t.over ? 'var(--warn)' : 'inherit';
                  return (
                    <tr key={c.id} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={tdStyle}><strong>{c.name}</strong>{c.lifecycle === 'retired' && <span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}> retired</span>}</td>
                      {COLS.map((col) => (
                        <td key={col.k} style={{ ...tdStyle, textAlign: 'right' }} title={(c.events?.[col.k] || 0) + ' events'}>
                          {money(c.costs?.[col.k])}
                          <span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}> ({c.events?.[col.k] || 0})</span>
                        </td>
                      ))}
                      <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 700 }}>{money(c.total)}</td>
                      <td style={{ ...tdStyle, textAlign: 'right', color: 'var(--ok)' }}>{money(c.billable)}</td>
                      <td style={{ ...tdStyle, textAlign: 'right', color: overColor, fontWeight: t.over ? 700 : 400 }}
                        title={t.limit ? `${t.usedPct}% of the Tier ${t.tier} limit (${money(t.limit)}). This month's usage fits Tier ${t.usageTier}.` : 'Set a base on the tier settings below to compare against tiers.'}>
                        {money(t.monthCost)}
                        {t.limit != null && <span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}> / {money(t.limit)}</span>}
                        {t.paused && <div className="mono" style={{ fontSize: 11 }}>paused</div>}
                      </td>
                      <td style={tdStyle}>
                        {isAdmin ? (
                          <select value={t.tier || 1} disabled={busy === c.id} onChange={(e) => changeTier(c, { tier: Number(e.target.value) })} style={inputStyle}>
                            {Array.from({ length: Math.max(10, t.tier || 1, t.usageTier || 1) }, (_, i) => i + 1).map((n) => (
                              <option key={n} value={n}>{n === 1 ? 'Base' : 'Tier ' + n}{base ? ` (${money(base * n)})` : ''}</option>
                            ))}
                          </select>
                        ) : <span>{(t.tier || 1) === 1 ? 'Base' : 'Tier ' + t.tier}</span>}
                        {t.usageTier > (t.tier || 1) && <div className="mono" style={{ fontSize: 11, color: 'var(--warn)' }}>usage fits Tier {t.usageTier}</div>}
                      </td>
                      <td style={tdStyle}>
                        {isAdmin ? (
                          <select value={t.overAction || 'flag'} disabled={busy === c.id} onChange={(e) => changeTier(c, { overAction: e.target.value })} style={inputStyle}>
                            <option value="flag">Flag only</option>
                            <option value="pause">Flag + pause AI</option>
                          </select>
                        ) : <span>{t.overAction === 'pause' ? 'Flag + pause AI' : 'Flag only'}</span>}
                      </td>
                      <td style={tdStyle}>
                        <a className="btn sm" href={`/api/clients/${c.id}/billing/csv${from || to ? '?' + [from && 'from=' + from, to && 'to=' + to].filter(Boolean).join('&') : ''}`}>
                          <Icon name="download" size={12} /> CSV
                        </a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              {clients.length > 0 && (
                <tfoot>
                  <tr style={{ borderTop: '2px solid var(--border)' }}>
                    <td style={{ ...tdStyle, fontWeight: 700 }}>All clients</td>
                    {COLS.map((col) => (
                      <td key={col.k} style={{ ...tdStyle, textAlign: 'right', fontWeight: 700 }}>
                        {money(clients.reduce((a, c) => a + (c.costs?.[col.k] || 0), 0))}
                      </td>
                    ))}
                    <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 700 }}>{money(grand)}</td>
                    <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 700, color: 'var(--ok)' }}>{money(clients.reduce((a, c) => a + (c.billable || 0), 0))}</td>
                    <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 700 }}>{money(clients.reduce((a, c) => a + (c.tier?.monthCost || 0), 0))}</td>
                    <td style={tdStyle} colSpan={3}></td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
        <div className="mono" style={{ color: 'var(--text-4)', fontSize: 11, marginTop: 10, lineHeight: 1.5 }}>
          Numbers in parentheses are event counts. Hedra avatar videos are priced at the exact cost Hedra reported (synced from the render server hourly); everything else is an estimate from the rate sheet below.
          HeyGen render counts accrue from the day render logging went live. "{data?.month || 'This month'} so far" is the calendar month to date
          {tiersOn ? ', compared with each client\u2019s tier.' : '. Cost tiers are off: nothing is flagged or paused yet.'}
        </div>
      </div>

      <TierSettings isAdmin={isAdmin} onChanged={load} />
      <RateSheet isAdmin={isAdmin} onChanged={load} />
    </div>
  );
}

// Tier settings: on/off, the base amount, and the base suggested from usage.
function TierSettings({ isAdmin, onChanged }) {
  const [d, setD] = useState(null);
  const [baseInput, setBaseInput] = useState('');
  const [msg, setMsg] = useState('');
  const [saving, setSaving] = useState(false);
  const load = () => api.billingTiers().then((x) => { setD(x); setBaseInput(x.settings.base != null ? String(x.settings.base) : ''); }).catch((e) => setMsg(e.message));
  useEffect(() => { load(); }, []);
  const save = async (body) => {
    setSaving(true); setMsg('');
    try { await api.saveBillingTiers(body); await load(); onChanged && onChanged(); setMsg('Saved.'); }
    catch (e) { setMsg(e.message || 'Could not save.'); }
    finally { setSaving(false); }
  };
  if (!d) return null;
  const s = d.settings, sug = d.suggestion || {};
  const base = s.base;
  return (
    <div className="card card-pad">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div className="label">COST TIERS</div>
        <span className="mono" style={{ fontSize: 12, color: s.enabled ? 'var(--ok)' : 'var(--text-4)' }}>{s.enabled ? 'ON — over-tier clients are flagged (and paused where set)' : 'OFF — tracking only, nothing flagged or paused'}</span>
      </div>
      <div style={{ fontSize: 13, color: 'var(--text-2)', marginTop: 8, lineHeight: 1.5, maxWidth: 760 }}>
        Each client is priced by their monthly AI cost. The base plan covers up to the base amount; every tier above adds one more base
        {base ? <> (Base up to {money(base)}, Tier 2 up to {money(base * 2)}, Tier 3 up to {money(base * 3)}, …)</> : null}.
        Set each client's tier and what happens when they go over in the table above. "Flag + pause AI" stops new scripts, renders, music, images and AI Visibility checks for that client until you raise their tier or the month rolls over.
      </div>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 12 }}>
        <span style={{ fontSize: 13 }}>Base (monthly AI cost)</span>
        <span className="mono">$</span>
        <input type="number" min="1" step="1" value={baseInput} disabled={!isAdmin || saving} onChange={(e) => setBaseInput(e.target.value)} style={{ ...inputStyle, width: 90 }} />
        {isAdmin && <button className="btn sm" disabled={saving || !baseInput} onClick={() => save({ base: Number(baseInput) })}>Save base</button>}
        {isAdmin && sug.base != null && sug.base !== base && (
          <button className="btn sm" disabled={saving} onClick={() => { setBaseInput(String(sug.base)); save({ base: sug.base }); }}>
            Use {money(sug.base)} (what clients use now)
          </button>
        )}
        {isAdmin && (
          <button className="btn sm" disabled={saving || (!s.enabled && !base)} onClick={() => save({ enabled: !s.enabled })}
            title={!base ? 'Set a base first' : ''}>
            {s.enabled ? 'Turn tiers off' : 'Turn tiers on'}
          </button>
        )}
      </div>
      {sug.clients && sug.clients.length > 0 && (
        <div className="mono" style={{ fontSize: 11, color: 'var(--text-4)', marginTop: 10, lineHeight: 1.6 }}>
          Last 30 days ({sug.from} to {sug.to}): {sug.clients.filter((c) => c.cost > 0).map((c) => `${c.name} ${money(c.cost)}`).join(' · ')}.
          The suggested base is the busiest active client, rounded up to the next $5, so no current client starts over their plan.
        </div>
      )}
      {msg && <div className="mono" style={{ fontSize: 12, marginTop: 8, color: msg === 'Saved.' ? 'var(--ok)' : 'var(--accent)' }}>{msg}</div>}
    </div>
  );
}

// Rate sheet: what one unit of each provider costs. Defaults are estimates.
function RateSheet({ isAdmin, onChanged }) {
  const [d, setD] = useState(null);
  const [vals, setVals] = useState({});
  const [msg, setMsg] = useState('');
  const [saving, setSaving] = useState(false);
  const load = () => api.billingRates().then((x) => { setD(x); setVals(Object.fromEntries(Object.entries(x.rates).map(([k, v]) => [k, String(v)]))); }).catch((e) => setMsg(e.message));
  useEffect(() => { load(); }, []);
  if (!d) return null;
  const save = async () => {
    setSaving(true); setMsg('');
    try {
      const body = {};
      for (const f of d.fields) if (vals[f.key] !== String(d.rates[f.key])) body[f.key] = Number(vals[f.key]);
      if (!Object.keys(body).length) { setMsg('Nothing changed.'); return; }
      await api.saveBillingRates(body); await load(); onChanged && onChanged(); setMsg('Saved.');
    } catch (e) { setMsg(e.message || 'Could not save.'); }
    finally { setSaving(false); }
  };
  const set = new Set(d.set || []);
  return (
    <div className="card card-pad">
      <div className="label">RATE SHEET</div>
      <div style={{ fontSize: 13, color: 'var(--text-2)', marginTop: 8, maxWidth: 760, lineHeight: 1.5 }}>
        What each unit costs you. Rates marked "default" are starting estimates, not your real prices: set them from your HeyGen, Anthropic, OpenAI, ElevenLabs and OpenRouter invoices so the totals and tiers are accurate.
      </div>
      <table style={{ borderCollapse: 'collapse', fontSize: 13, marginTop: 10 }}>
        <tbody>
          {d.fields.map((f) => (
            <tr key={f.key} style={{ borderTop: '1px solid var(--border)' }}>
              <td style={tdStyle}><strong>{f.label}</strong><div className="mono" style={{ fontSize: 11, color: 'var(--text-4)' }}>{f.unit}</div></td>
              <td style={tdStyle}>
                {f.key !== 'markup' && <span className="mono">$ </span>}
                <input type="number" min="0" step="any" value={vals[f.key] ?? ''} disabled={!isAdmin || saving}
                  onChange={(e) => setVals((v) => ({ ...v, [f.key]: e.target.value }))} style={{ ...inputStyle, width: 110 }} />
                {f.key === 'markup' && <span className="mono"> x</span>}
              </td>
              <td style={tdStyle}>{!set.has(f.key) && <span className="mono" style={{ fontSize: 11, color: 'var(--warn)' }}>default</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {isAdmin && <div className="row" style={{ gap: 8, marginTop: 10 }}><button className="btn sm" disabled={saving} onClick={save}>Save rates</button></div>}
      {msg && <div className="mono" style={{ fontSize: 12, marginTop: 8, color: msg === 'Saved.' ? 'var(--ok)' : 'var(--accent)' }}>{msg}</div>}
    </div>
  );
}

const thStyle = { textAlign: 'left', padding: '8px 10px', color: 'var(--text-4)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em' };
const tdStyle = { padding: '8px 10px' };

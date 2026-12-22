// components/scripts.jsx — Scripts tab. Real Claude generation against the live
// VoiceCast API (same origin): pick a client, choose channels, generate copy
// grounded in the client's brief, verified against their PAMW, with history.

import React, { useState, useEffect, useRef } from 'react'
import { api, generateVideo, listVideos, hedraModels, HEDRA_GROUPS, hedraKind, hedraBody, pickHedraRes } from './api.js'
import { clientToken, ep as epApi } from './dashboard-api.js'
import { scriptEpLabel } from './episodes.jsx'
import { slotForPart } from './parts.js'
import { fmtStamp, Icon, ensureOperatorName, authOperatorName, ExpressionTags, buildArchiveZip, SendReviewModal, ApprovalMethodModal, approvalMethodLabel, buildMotionPrompt } from './shared.jsx'
import { TopicsSection, LookPicker } from './brief.jsx'
import { HighlightedText, locateQuote } from './annotate.jsx'
import { NotesThread } from './notes-thread.jsx'
import { PromptLibrary } from './prompt-library.jsx'
import { splitParts } from './parts.js'

const CHANNEL_FALLBACK = [
  { key: 'longform',  label: 'Longform (5–7 min)', variants: 1 },
  { key: 'shortform', label: 'Shortform (under 1 min)', variants: 3 },
  { key: 'static',    label: 'Static post', variants: 1 },
  { key: 'tvradio',   label: 'TV / Radio spot', variants: 3 },
  { key: 'blog',      label: 'Blog post', variants: 1 },
];

// One topic in, the whole week's episode out: longform + all 3 shortforms +
// the blog, generated together under one batch so they share an episode and
// (per the deadline-ladder feature) approving the longform blankets the rest.
// Replaces the old per-channel checkbox picker with 4 fixed generation types
// plus the manual "write your own" entry below.
const GENERATION_PRESETS = [
  { key: 'episode', label: 'Episode', desc: 'Longform + 3 shortforms + blog — one topic, the whole week', channels: ['longform', 'shortform', 'blog'] },
  { key: 'static',  label: 'Static post', desc: 'One caption for a single image or graphic post', channels: ['static'] },
  { key: 'tvradio', label: 'TV / Radio spot', desc: ':15 / :30 / :60 broadcast versions', channels: ['tvradio'] },
  { key: 'blog',    label: 'Blog post', desc: 'A one-off blog post outside the weekly episode', channels: ['blog'] },
];

// Length helpers. Module scope so both the batch result cards and the history
// rows can show them, not just the edit modal. 850 chars/min is the read rate.
const charCount = (t) => String(t || '').trim().length;
const readTime = (t) => {
  const mins = charCount(t) / 850;
  return mins < 1 ? `${Math.max(1, Math.round(mins * 60))} sec` : `${mins.toFixed(1)} min`;
};

// Format a SQLite UTC datetime ('YYYY-MM-DD HH:MM:SS') as local date + time.
const fmtTs = (t) => {
  if (!t) return '';
  const d = new Date(String(t).replace(' ', 'T') + 'Z');
  return isNaN(d) ? String(t) : d.toLocaleString();
};

// Word-level diff between the pre-revision body and the current body, so the
// dashboard can highlight exactly what changed when a script is revised to the
// client's requested changes. LCS over whitespace-delimited tokens.
function diffWords(prev, next) {
  const a = String(prev || '').split(/(\s+)/);
  const b = String(next || '').split(/(\s+)/);
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  const push = (type, text) => {
    const last = out[out.length - 1];
    if (last && last.type === type) last.text += text; else out.push({ type, text });
  };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { push('same', b[j]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { push('del', a[i]); i++; }
    else { push('add', b[j]); j++; }
  }
  while (i < n) { push('del', a[i]); i++; }
  while (j < m) { push('add', b[j]); j++; }
  return out;
}

function ChangeHighlight({ prev, next }) {
  const parts = diffWords(prev, next);
  return (
    <div style={{ marginTop: 6, padding: '8px 10px', borderRadius: 6, background: 'var(--surface-2)', border: '1px solid var(--border)', fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
      <div className="mono" style={{ fontSize: 11, color: 'var(--text-4)', marginBottom: 6 }}>
        What changed &middot; <span style={{ background: 'rgba(46,160,67,0.22)' }}>added</span> &middot; <span style={{ textDecoration: 'line-through', color: 'var(--accent)' }}>removed</span>
      </div>
      {parts.map((prt, k) =>
        prt.type === 'same' ? <span key={k}>{prt.text}</span>
        : prt.type === 'add' ? <span key={k} style={{ background: 'rgba(46,160,67,0.22)' }}>{prt.text}</span>
        : <span key={k} style={{ textDecoration: 'line-through', color: 'var(--accent)', opacity: 0.7 }}>{prt.text}</span>
      )}
    </div>
  );
}

// Compact type prefix so scripts on the same topic can be told apart in any
// listing — shortform variants number themselves (SF1/SF2/SF3), longform and
// blog don't need to. Duplicated in client-detail.jsx and episodes.jsx (no
// shared module between these views) — change one, change all three.
const typePrefix = (channel, variant) => {
  if (channel === 'shortform') return 'SF' + (variant || 1);
  if (channel === 'longform') return 'LF';
  if (channel === 'tvradio') return 'TV' + (variant || 1);
  if (channel === 'blog') return 'Blog';
  return (channel || '—').slice(0, 2).toUpperCase();
};
// Skipped when the title already starts with "E{n} -" so it never doubles up.
const FOLLOW_NOTE = {
  recast: 'Updated from the longform. The video still has the old wording, so recast it.',
  edited: "The longform changed, but this shortform doesn't match its text, so it wasn't updated. Check it.",
  removed: 'Its passage was cut or rewritten in the longform, so it was not updated. Choose new text.',
  too_long: 'The updated passage is over the shortform limit, so it was not changed. Trim it.',
};
// Shortform auto-fix notes (server: lib/timeliness.js). Season notes from the
// removed season check (2026-11-30) are hidden.
const fmtAir = (iso) => { try { return new Date(String(iso).slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }); } catch { return iso; } };
const airLabel = (a) => (a && a.date ? `${a.basis === 'planner' ? '' : '~'}${fmtAir(a.date)}${a.basis === 'planner' ? ' (Planner)' : ' (projected)'}` : '');
const autoFixText = (f) => {
  const q = (arr) => (arr || []).map((t) => `“${t}”`).join(', ');
  if (f.kind === 'shortform') {
    const parts = [];
    if (f.fixed && f.removed) parts.push(`Auto-fixed: removed “${f.removed}” from the start so the clip stands on its own.`);
    if (f.backrefs && f.backrefs.length) parts.push(`Still refers back to earlier in the episode: ${q(f.backrefs)}.`);
    if (f.note) parts.push(f.note);
    return parts.join(' ');
  }
  return f.note || '';
};
const readAutoFix = (h) => { try { const a = JSON.parse(h.auto_fix || '[]'); return Array.isArray(a) ? a.filter((f) => f && f.kind !== 'season') : []; } catch { return []; } };
const epPrefix = (s) => { const n = String(s.episode_number || '').trim().replace(/^E/i, ''); return n && !/^E\d+\s*[-–]/i.test(String(s.title || '').trim()) ? `E${n} - ` : ''; };
// Who delivers an episode (scripts.production_mode). Avatar = cast to the
// client's twin; UGC = the client records it themselves in the portal.
const PRODUCTION_OPTIONS = [
  { key: 'avatar', label: 'Avatar cast' },
  { key: 'ugc_video', label: 'Client records — video' },
  { key: 'ugc_voice', label: 'Client records — voice' },
];
const isUgc = (s) => !!s && (s.production_mode === 'ugc_video' || s.production_mode === 'ugc_voice');
const productionLabel = (s) => (PRODUCTION_OPTIONS.find((o) => o.key === (s && s.production_mode)) || PRODUCTION_OPTIONS[0]).label;
const selectStyle = { minHeight: 0, height: 44, fontSize: 15, width: '100%', background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', font: 'inherit', padding: '0 10px' };

const castTitleFor = (s) => `${epPrefix(s)}${typePrefix(s.channel, s.variant)}: ${(s.title && s.title.trim()) || (s.topic && s.topic.trim()) || 'Untitled'}`;

// Shared input/select style for the batch-cast modal.
const inputStyle = { background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', padding: '8px 10px', fontFamily: 'inherit', fontSize: 13, boxSizing: 'border-box' };

// Delivery → HeyGen motion prompt (mirrors Studio's single-cast controls).
const DELIVERY_PROMPTS = {
  calm: 'calm, measured delivery; steady and composed; subtle natural movement',
  warm: 'warm, friendly delivery with a natural smile; relaxed and engaged; gentle head movement',
  energetic: 'upbeat, energetic delivery; lively hand gestures and animated facial expression; confident and dynamic',
  laughing: 'joyful, laughing delivery; genuine laughter and a big warm smile; playful and animated',
  serious: 'serious, authoritative delivery; composed and confident; steady gaze with minimal smiling',
};

// Per-channel accent colors so longform / shortform / blog cards are
// distinguishable at a glance. Applied to badges and a left card stripe.
const CHANNEL_COLOR = { longform: '#2e5f8f', shortform: '#b8852a', tvradio: '#8a4a8f', blog: '#5d8c3a' };
// Channels that carry social hashtags. Keep in sync with `social: true` in
// voicecast/src/scripts/channels.js.
const SOCIAL_CHANNELS = new Set(['shortform', 'tvradio', 'static']);
const chColor = (ch) => CHANNEL_COLOR[ch] || 'var(--text-4)';
const chBadgeStyle = (ch) => ({ color: chColor(ch), borderColor: chColor(ch), background: 'color-mix(in srgb, ' + chColor(ch) + ' 10%, white)' });
const chStripe = (ch) => ({ borderLeft: '3px solid ' + chColor(ch) });

// Print a script in a clean proofing layout via a print window.
const printScript = (h, label) => {
  const esc = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const w = window.open('', '_blank', 'width=760,height=900');
  if (!w) return;
  w.document.write(`<!doctype html><html><head><title>${esc(h.title || h.topic || 'Script')}</title>
    <style>body{font-family:Georgia,serif;max-width:640px;margin:40px auto;color:#222;line-height:1.7}
    .meta{font-family:monospace;font-size:12px;color:#666;border-bottom:1px solid #ccc;padding-bottom:12px;margin-bottom:20px}
    h1{font-size:22px;margin:0 0 6px} .body{white-space:pre-wrap;font-size:15px}
    .desc{white-space:pre-wrap;font-size:14px;margin:0 0 20px;padding:10px 14px;border-left:3px solid #8b0f05;background:#faf7f0}
    .desc b{display:block;font-family:monospace;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#666;margin-bottom:2px}</style></head><body>
    <h1>${esc(epPrefix(h) + (h.title || h.topic || 'Untitled'))}</h1>
    <div class="meta">${esc(label)}${h.variant ? ' · v' + h.variant : ''}${h.topic ? ' · topic: ' + esc(h.topic) : ''} · ${String(h.body || '').length.toLocaleString()} chars${h.created_at ? ' · ' + String(h.created_at).slice(0, 10) : ''}</div>
    ${h.description && String(h.description).trim() ? `<div class="desc"><b>Description</b>${esc(String(h.description).trim())}</div>` : ''}
    <div class="body">${esc(h.body)}</div></body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 250);
};

// Shortform clips cut from the client's own longform recording (UGC slice 5):
// one row per shortform — which part it came from, the span, how well the
// quote matched — with Adjust (hand-set start/end, re-cut) and Make/Re-make.
const fmtSec = (s) => (s == null ? '–' : `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`);
function UgcClipsPanel({ clientId, lf, history, onOpenEpisode }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [edit, setEdit] = useState(null);   // { sfId, start, end }
  const load = React.useCallback(() => epApi.ugcClips(clientId, lf.id).then((d) => { setErr(''); setData(d); }).catch((e) => setErr(e.message)), [clientId, lf.id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {   // poll while clips are being made
    if (!data || !data.running) return undefined;
    const t = setTimeout(load, 3000);
    return () => clearTimeout(t);
  }, [data, load]);
  const cut = async (body) => {
    try { await epApi.cutUgcClips(clientId, lf.id, body); setEdit(null); await load(); }
    catch (e) { setErr(e.message); }
  };
  const clips = (data && data.clips) || [];
  const running = !!(data && data.running);
  const sfLabel = (id) => { const s = history.find((x) => x.id === id); return s ? `SF${s.variant || ''}` : `#${id}`; };
  const anyManual = clips.some((c) => c.auto === 0);
  const inp = { width: 70, height: 26, fontSize: 12, background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 4, padding: '0 6px', fontFamily: 'var(--f-mono)' };
  return (
    <div style={{ flexBasis: '100%', marginTop: 6, padding: '8px 10px', border: '1px dashed var(--border)', borderRadius: 'var(--r-sm)' }}>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="label">SHORTFORM CLIPS</span>
        <button className="btn sm" disabled={running}
          onClick={() => { if (!anyManual || window.confirm('Re-make every clip? Clips you adjusted by hand will be re-matched automatically.')) cut({}); }}
          title="Find each shortform's quote in the client's longform recording, add their lead-in take, and make a 9:16 clip in the shortform's episode.">
          <Icon name="sparkle" size={12} /> {running ? 'Making clips…' : clips.length ? 'Re-make all clips' : 'Make shortform clips'}
        </button>
        {running && <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>Transcribing and cutting — this can take a few minutes.</span>}
      </div>
      {err && <div className="mono" style={{ fontSize: 11, color: 'var(--accent)', marginTop: 4 }}>{err}</div>}
      {clips.map((c) => (
        <div key={c.sf_script_id} className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 6, fontSize: 12 }}>
          <strong className="mono" style={{ minWidth: 34 }}>{sfLabel(c.sf_script_id)}</strong>
          {c.status === 'pending' && <span className="mono" style={{ color: 'var(--text-3)' }}>working…</span>}
          {c.status === 'error' && <span className="mono" style={{ color: 'var(--accent)' }}>✕ {c.error}</span>}
          {c.status === 'done' && (edit && edit.sfId === c.sf_script_id ? (
            <>
              <span className="mono">{String(c.part_slot || '').replace('part', 'Part ')} from</span>
              <input type="number" step="0.1" min="0" value={edit.start} onChange={(e) => setEdit({ ...edit, start: e.target.value })} style={inp} />
              <span className="mono">to</span>
              <input type="number" step="0.1" min="0" value={edit.end} onChange={(e) => setEdit({ ...edit, end: e.target.value })} style={inp} />
              <span className="mono" style={{ color: 'var(--text-4)' }}>seconds</span>
              <button className="btn sm" onClick={() => cut({ sfId: c.sf_script_id, start: Number(edit.start), end: Number(edit.end) })}>Re-cut</button>
              <button className="btn sm" onClick={() => setEdit(null)}>Cancel</button>
            </>
          ) : (
            <>
              <span className="mono" style={{ color: 'var(--ok)' }}>✓</span>
              <span className="mono">{String(c.part_slot || '').replace('part', 'Part ')} {fmtSec(c.start_sec)}–{fmtSec(c.end_sec)}</span>
              <span className="mono" style={{ color: 'var(--text-4)' }}>{c.has_lead ? '+ lead-in' : 'no lead-in take'}</span>
              {c.auto === 0
                ? <span className="mono" style={{ color: 'var(--text-3)' }}>set by hand</span>
                : <span className="mono" style={{ color: c.match < 0.7 ? 'var(--gold-2)' : 'var(--text-4)' }}
                    title={c.match < 0.7 ? 'Less than 70% of the quote was found word for word — the client may have gone off-script. Play it and adjust if needed.' : 'Share of the quote found word for word in the recording.'}>
                    match {Math.round((c.match || 0) * 100)}%{c.match < 0.7 ? ' — check' : ''}
                  </span>}
              <button className="btn sm" disabled={running} onClick={() => setEdit({ sfId: c.sf_script_id, start: c.start_sec, end: c.end_sec })}>Adjust</button>
              {c.episode_id && onOpenEpisode && <button className="btn sm" onClick={() => onOpenEpisode(clientId, c.episode_id)}>Open episode</button>}
            </>
          ))}
        </div>
      ))}
    </div>
  );
}

const ScriptsView = ({ onCastScript, onOpenEpisode, activeClientId, onSelectClient, onBackToStudio, topicRequest, onTopicConsumed, scriptRequest, onScriptRequestConsumed } = {}) => {
  const [clients, setClients] = useState([]);
  const [clientId, setClientId] = useState(null);
  const [brief, setBrief] = useState(null);
  const [channels, setChannels] = useState(CHANNEL_FALLBACK);
  const [preset, setPreset] = useState('episode');
  const [topic, setTopic] = useState('');
  const [jobNumber, setJobNumber] = useState('');
  const [episodeNumber, setEpisodeNumber] = useState('');
  const [lfParts, setLfParts] = useState(1);   // 1, 2 or 3 part longform (each part 5–6 min)
  const [prodMode, setProdMode] = useState('avatar');   // avatar | ugc_video | ugc_voice
  const [extra, setExtra] = useState('');
  const [provider, setProvider] = useState('claude');
  const [results, setResults] = useState([]);
  const [history, setHistory] = useState([]);
  const [ugcByScript, setUgcByScript] = useState({});   // longform id -> client's recording (portal Record)
  const [ugcBusy, setUgcBusy] = useState(null);
  const [recordFor, setRecordFor] = useState(null);      // UGC longform being sent "ready to record"
  const [sendingRecord, setSendingRecord] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [sendScript, setSendScript] = useState(null);   // script being sent for approval (opens the modal)
  const [sendingApproval, setSendingApproval] = useState(false);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);
  const [diffOpen, setDiffOpen] = useState(null);
  const [expandedTopic, setExpandedTopic] = useState(null);
  const [renamingTopic, setRenamingTopic] = useState(null); // { from, to }
  const [editBody, setEditBody] = useState('');
  const editBodyRef = useRef(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editHashtags, setEditHashtags] = useState('');
  const [editJob, setEditJob] = useState('');
  const [editEpisode, setEditEpisode] = useState('');
  const [revisePrompt, setRevisePrompt] = useState('');
  const [revising, setRevising] = useState(false);
  const [reviseNote, setReviseNote] = useState('');
  // Slice 5: embedded Topics panel reload signal, multi-select + batch cast.
  const [topicsReload, setTopicsReload] = useState(0);
  const [selected, setSelected] = useState(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchMsg, setBatchMsg] = useState('');
  const topRef = useRef(null);
  const genLock = useRef(false);   // synchronous guard against overlapping generate() calls
  const toggleSel = (id) => setSelected((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // Batch-cast modal: format options applied to every selected script, then a
  // client-side queue submits one render at a time (same path as single-cast).
  const [castOpen, setCastOpen] = useState(false);
  const [showAired, setShowAired] = useState(false);
  const [swapOpen, setSwapOpen] = useState(false);
  const [swapA, setSwapA] = useState('');
  const [swapB, setSwapB] = useState('');
  const [swapPreview, setSwapPreview] = useState(null);
  const [swapBusy, setSwapBusy] = useState(false);
  const [swapErr, setSwapErr] = useState('');
  const [swapReason, setSwapReason] = useState('');   // required: why the episodes are being swapped
  // Episode holds: pause an episode (later ones move up a number) until a date.
  const [holds, setHolds] = useState([]);
  const [holdOpen, setHoldOpen] = useState(false);
  const [holdEp, setHoldEp] = useState('');
  const [holdUntil, setHoldUntil] = useState('');
  const [holdPreview, setHoldPreview] = useState(null);
  const [holdBusy, setHoldBusy] = useState(false);
  const [holdErr, setHoldErr] = useState('');
  const [holdReason, setHoldReason] = useState('');   // required: why the episode is going on hold
  const [castAvatars, setCastAvatars] = useState([]);       // [{ id, name, _token }]
  const [castAvatarId, setCastAvatarId] = useState(null);
  const [castLoadingAv, setCastLoadingAv] = useState(false);
  const [castAspect, setCastAspect] = useState('auto');     // 'auto' | '16:9' | '9:16' | '1:1'
  const [castEngine, setCastEngine] = useState('auto');     // 'auto' | 'avatar_v' | 'avatar_iv' | 'avatar_iii' | 'hedra:<model>'
  // Hedra engine: shown only when the render server has it switched on.
  const [castHedra, setCastHedra] = useState({ enabled: false, models: [] });
  const [castHedraRes, setCastHedraRes] = useState('1080p');
  useEffect(() => { hedraModels().then((h) => setCastHedra({ enabled: !!h.enabled, models: (h.models || []).filter((m) => ['voice', 'reference'].includes(hedraKind(m))) })); }, []);
  // Batch casts speak each script, so models that ignore the voice are Studio-only.
  const castIsHedra = String(castEngine).startsWith('hedra:');
  const castHedraModel = castIsHedra ? castHedra.models.find((m) => m.id === castEngine.slice(6)) : null;
  const castHedraOpt = (castHedraModel && castHedraModel.options) || {};
  const castHedraResList = castHedraOpt.resolutions || ['540p', '720p', '1080p'];
  const castEffRes = pickHedraRes(castHedraResList, castHedraRes);
  const [castExpr, setCastExpr] = useState('low');          // 'low' | 'medium' | 'high'
  const [castDelivery, setCastDelivery] = useState('calm');
  const [castCustom, setCastCustom] = useState('');         // custom delivery/expression text — overrides the preset (same as Studio)
  const [castProgress, setCastProgress] = useState(null);   // { done, total, failed: [] }

  // manual entry
  const [manualOpen, setManualOpen] = useState(false);
  const [manualChannel, setManualChannel] = useState('longform');
  const [manualTopic, setManualTopic] = useState('');
  const [manualBody, setManualBody] = useState('');
  const manualBodyRef = useRef(null);

  // Topic handed off from the Brief's Topics queue. Preload it into the topic
  // field and remember its queue id — the queue entry is deleted only after a
  // generation actually succeeds, so navigating away never loses a topic.
  const [pendingTopicId, setPendingTopicId] = useState(null);
  // Preload a queued topic into the generator form. Shared by the Brief hand-off
  // (topicRequest prop) and the Topics panel embedded on this page.
  const applyTopicRequest = (t) => {
    if (!t) return;
    setTopic(t.text || '');
    setJobNumber(t.job_number || '');
    setEpisodeNumber(t.episode_number || '');
    if (t.preset && GENERATION_PRESETS.some((p) => p.key === t.preset)) {
      // The topic's own saved generation type (added with the topic itself,
      // not chosen again at send time).
      setPreset(t.preset);
    } else if (Array.isArray(t.channels) && t.channels.length) {
      // Back-compat: an older topic-queue hand-off shape (raw channel list,
      // pre-dating the saved `preset` field) — map to the closest preset.
      if (t.channels.includes('longform')) setPreset('episode');
      else if (t.channels.includes('static')) setPreset('static');
      else if (t.channels.includes('tvradio')) setPreset('tvradio');
      else if (t.channels.includes('blog')) setPreset('blog');
    }
    if (t.extra != null) setExtra(t.extra);
    setPendingTopicId(t.id ?? null);
    if (topRef.current) topRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  useEffect(() => {
    if (!topicRequest) return;
    applyTopicRequest(topicRequest);
    if (onTopicConsumed) onTopicConsumed();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicRequest]);

  useEffect(() => {
    api.listClients()
      .then(cs => { setClients(cs || []); if (cs && cs.length) setClientId(activeClientId && cs.some((c) => c.id === activeClientId) ? activeClientId : cs[0].id); })
      .catch(e => setErr(e.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!clientId) return;
    setBrief(null); setHistory([]); setResults([]); setErr(''); setSelected(new Set());
    api.getBrief(clientId).then(setBrief).catch(() => {});
    api.listScripts(clientId).then(s => setHistory(s || [])).catch(() => {});
    setHolds([]); api.listHolds(clientId).then(h => setHolds(h || [])).catch(() => {});
    api.channels(clientId).then(ch => { if (Array.isArray(ch) && ch.length) setChannels(ch); }).catch(() => {});
  }, [clientId]);

  // Client-recorded episodes: whenever the script list changes, fetch the takes
  // the client has made in the portal (status + "Build episode from recording").
  useEffect(() => {
    if (!clientId || !history.some(isUgc)) return;
    epApi.ugcList(clientId)
      .then((u) => setUgcByScript(Object.fromEntries(((u && u.episodes) || []).map((e) => [e.scriptId, e]))))
      .catch(() => {});
  }, [clientId, history]);

  const activePreset = GENERATION_PRESETS.find((p) => p.key === preset) || GENERATION_PRESETS[0];
  // Only channels the server actually knows about (guards a stale bundle
  // running against a backend that hasn't picked up a new channel yet).
  const chosen = activePreset.channels.filter((k) => channels.some((c) => c.key === k));
  const chosenScriptCount = chosen.reduce((n, k) => n + ((channels.find((c) => c.key === k) || {}).variants || 1), 0);

  const refreshHistory = async () => {
    try { const s = await api.listScripts(clientId); setHistory(s || []); } catch { /* noop */ }
    try { const h = await api.listHolds(clientId); setHolds(h || []); } catch { /* noop */ }
  };

  const generate = async () => {
    if (!clientId || chosen.length === 0) return;
    // Synchronous lock: blocks a second call before React's `busy` state has
    // propagated (double-click, navigation re-fire) — prevents duplicate batches.
    // The lock is held through the unverified-brief confirm + retry below, so
    // the button can't start a second batch while the first is still running.
    if (genLock.current) return;
    genLock.current = true;
    setBusy(true); setErr('');
    const payload = {
      topic: topic.trim(),
      channels: chosen,
      extra: extra.trim() || undefined,
      job_number: jobNumber.trim() || undefined,
      episode_number: episodeNumber.trim() || undefined,
      parts: chosen.includes('longform') ? lfParts : undefined,
      production_mode: prodMode,
      provider,
    };
    try {
      let out;
      try {
        out = await api.generate(clientId, payload);
      } catch (e) {
        if (e.message !== 'brief_not_verified') throw e;
        // The brief isn't QA-verified — warn, and if the operator proceeds,
        // record who bypassed it and retry (same lock, same request).
        const ok = window.confirm("This client's brief has NOT been verified for accuracy.\n\nProceed with script generation anyway? Your name will be recorded on these scripts as having bypassed the verification check.");
        const who = ok ? ensureOperatorName() : null;
        if (!who) { setErr('Generation cancelled — brief not verified.'); return; }
        out = await api.generate(clientId, { ...payload, qa_bypass_by: who });
      }
      setResults(out.scripts || []);
      if (pendingTopicId != null) {
        try { await api.deleteTopic(clientId, pendingTopicId); } catch { /* queue entry may already be gone */ }
        setPendingTopicId(null);
        setTopicsReload((n) => n + 1); // refresh the embedded Topics panel
      }
      await refreshHistory();
    } catch (e) {
      if (e.message === 'duplicate_batch') {
        // The server blocked a duplicate run — just show what's already there.
        setErr('Scripts for this topic were just generated — showing the latest below.');
        await refreshHistory();
      } else {
        setErr(e.message);
      }
    }
    finally { setBusy(false); genLock.current = false; }
  };

  const addManual = async () => {
    if (!manualBody.trim()) return;
    setBusy(true); setErr('');
    try {
      await api.manual(clientId, { channel: manualChannel, topic: manualTopic.trim() || undefined, body: manualBody });
      setManualBody(''); setManualTopic(''); setManualOpen(false);
      await refreshHistory();
    } catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  };

  const [askApprove, setAskApprove] = React.useState(null); // { sid, status } — awaiting "how was it approved?"
  const setApproval = async (sid, approval_status, status, extra) => {
    // Staff marking approved on the client's behalf: record how it was approved.
    if (approval_status === 'approved' && !extra) { setAskApprove({ sid, status }); return; }
    try {
      const payload = { approval_status };
      if (extra) { payload.approval_method = extra.method; payload.approval_method_note = extra.note; }
      if (status) payload.status = status;
      if (approval_status === 'approved') {
        // Signed in → stamp the locked account name, no prompt. Pre-auth (dev)
        // falls back to asking so the field is never silently blank.
        const locked = authOperatorName();
        if (locked) {
          payload.approval_by = locked;
        } else {
          const who = window.prompt('Approved by (name):', '');
          if (who === null) return; // cancelled
          if (who.trim()) payload.approval_by = who.trim();
        }
      }
      await api.updateScript(clientId, sid, payload);
      await refreshHistory();
    } catch (e) { setErr(e.message); }
  };
  // Undo a "Mark approved" — reverts the script to draft / no approval state.
  const undoApproval = async (sid) => {
    try {
      await api.updateScript(clientId, sid, { approval_status: 'none', status: 'draft', approval_by: '', approval_method: '', approval_method_note: '' });
      await refreshHistory();
    } catch (e) { setErr(e.message); }
  };
  const saveTopicRename = async () => {
    if (!renamingTopic || !renamingTopic.to.trim() || renamingTopic.to.trim() === renamingTopic.from) { setRenamingTopic(null); return; }
    try {
      await api.renameScriptTopic(clientId, renamingTopic.from, renamingTopic.to.trim());
      setRenamingTopic(null); setExpandedTopic(null);
      await refreshHistory();
    } catch (e) { setErr(e.message); }
  };
  // Delete every script in one history card. Cards group by episode #, so
  // delete exactly these scripts — never everything that shares the topic.
  const deleteTopicGroup = async (g) => {
    if (!window.confirm(`Delete all ${g.items.length} script${g.items.length > 1 ? 's' : ''} in “${g.epLabel}${g.topic}”? This can’t be undone.`)) return;
    try {
      for (const h of g.items) await api.deleteScript(clientId, h.id);
      setExpandedTopic(null);
      setSelected(new Set());
      await refreshHistory();
    } catch (e) { setErr(e.message || 'Could not delete the topic.'); }
  };

  // Render one script as a readable .md file for the archive zip.
  const scriptMd = (h) => {
    const title = (h.title && h.title.trim()) || (h.topic && h.topic.trim()) || `Script ${h.id}`;
    const parts = [`# ${title}`, '', `_${labelFor(h.channel)}${h.job_number ? ` · Job ${h.job_number}` : ''}${h.episode_number ? ` · E${String(h.episode_number).replace(/^E/i, '')}` : ''}_`, '', h.body || ''];
    if (h.description) parts.push('', '## Description', '', h.description);
    if (h.hashtags) parts.push('', '## Hashtags', '', h.hashtags);
    return parts.join('\n');
  };
  const safe = (s) => String(s || '').replace(/[^\w-]+/g, '_').slice(0, 50);

  // Archive one script: download a .zip (script .md + manifest), then offer delete.
  const archiveScript = async (h) => {
    setErr('');
    try {
      await buildArchiveZip({
        zipName: `script-${h.id}-${safe(h.title || h.topic || 'script')}.zip`,
        texts: [{ name: `${typePrefix(h.channel, h.variant)}-${h.id}.md`, content: scriptMd(h) }],
        manifest: { type: 'script', ...h, archivedAt: new Date().toISOString() },
      });
      if (!window.confirm('Archive .zip downloaded. Delete this script permanently now?')) return;
      await remove(h.id);
    } catch (e) { setErr('Archive failed — nothing was deleted: ' + (e.message || e)); }
  };

  // Archive a whole topic of scripts as one zip (download only — no delete here;
  // "Delete all" is a separate button).
  const archiveTopicGroup = async (g) => {
    setErr('');
    try {
      await buildArchiveZip({
        zipName: `${g.ep ? 'E' + safe(g.ep) + '-' : ''}topic-${safe(g.topic || 'untitled')}.zip`,
        texts: g.items.map((h) => ({ name: `${typePrefix(h.channel, h.variant)}-${h.id}.md`, content: scriptMd(h) })),
        manifest: {
          type: 'topic', topic: g.topic, episode_number: g.ep || null, count: g.items.length,
          scripts: g.items.map((h) => ({ id: h.id, channel: h.channel, title: h.title, job_number: h.job_number })),
          archivedAt: new Date().toISOString(),
        },
      });
    } catch (e) { setErr('Topic archive failed: ' + (e.message || e)); }
  };

  // Load the client's ready avatars, merged across ALL invite tokens (avatars
  // recorded under one invite can live under a different mirrored record — same
  // approach Studio uses so the list is never wrongly empty). Each entry keeps
  // its own token, which the render call needs.
  const loadCastAvatars = async () => {
    setCastLoadingAv(true);
    try {
      const tokens = [];
      try {
        const res = await api.listClientInvites(clientId);
        const rows = Array.isArray(res) ? res : (res && res.invites ? res.invites : []);
        for (const iv of rows) if (iv && iv.token) tokens.push(iv.token);
      } catch { /* fall through to the ambient client token below */ }
      // No invite rows (e.g. a freshly created client) — fall back to the
      // client's ambient token, exactly as Studio does, so a set-up avatar is
      // never missed.
      if (tokens.length === 0) {
        try { const tok = await clientToken(clientId); if (tok) tokens.push(tok); } catch { /* none */ }
      }
      const found = [];
      const seen = new Set();
      let talent = null;   // [{ t, token }] from the first token that answers
      for (const t of tokens) {
        try {
          const r = await api.listAvatars(t);
          for (const a of (r && r.avatars) || []) {
            // Any avatar with a HeyGen id is castable (match Studio) — don't
            // filter on status, which can be a value other than 'ready'.
            if (a.heygen_avatar_id && !seen.has(a.id)) {
              seen.add(a.id);
              found.push({ id: a.id, name: a.name || a.title || ('Avatar ' + a.id), heygen_group_id: a.heygen_group_id, heygen_avatar_id: a.heygen_avatar_id, _token: t });
            }
          }
          if (!talent && r && Array.isArray(r.talent)) talent = r.talent.map((x) => ({ x, token: t }));
        } catch { /* try next token */ }
      }
      // Shared talent library (generic AI announcers/voiceovers) — castable for
      // every client, including one with no twin of their own. Same as Studio:
      // cast with avatar_id "talent:<id>"; the render engine mirrors it per client.
      for (const { x, token } of talent || []) {
        found.push({ id: x.id, name: x.name, heygen_group_id: x.heygen_group_id, heygen_avatar_id: x.heygen_avatar_id, voice_name: x.voice_name, _talent: true, _token: token });
      }
      setCastAvatars(found);
      if (found.length && !found.some((a) => a.id === castAvatarId)) setCastAvatarId(found[0].id);
      return found;
    } finally { setCastLoadingAv(false); }
  };

  // Open the batch-cast options modal for the selected scripts.
  const openCastModal = async () => {
    const items = history.filter((h) => selected.has(h.id) && h.body && h.body.trim() && !isUgc(h));
    const skipped = history.filter((h) => selected.has(h.id) && isUgc(h)).length;
    if (skipped) setBatchMsg(`${skipped} selected script${skipped > 1 ? 's are' : ' is'} set to “Client records”, so ${skipped > 1 ? 'they were' : 'it was'} left out of the cast.`);
    if (!items.length) return;
    setErr(''); setCastProgress(null); setCastOpen(true);
    loadCastAvatars();
  };

  // Run the queue: submit one render per selected script with the chosen format
  // options, sequentially (same proven path as single-cast). Failures are
  // collected and reported per item instead of silently skipped.
  const runCast = async () => {
    const items = history.filter((h) => selected.has(h.id) && h.body && h.body.trim() && !isUgc(h));
    if (!items.length) return;
    const avatar = castAvatars.find((a) => a.id === castAvatarId);
    if (!avatar) { setErr('Pick an avatar to cast with.'); return; }
    setBatchBusy(true); setErr('');
    const failed = [];
    let done = 0;
    const deliveryText = castCustom.trim() || DELIVERY_PROMPTS[castDelivery];
    // A multi-part longform is cast one render per part.
    const units = items.flatMap((h) => {
      const ps = h.channel === 'longform' ? splitParts(h.body) : [h.body];
      return ps.length > 1 ? ps.map((body, i) => ({ h, body, part: i + 1 })) : [{ h, body: h.body, part: null }];
    });
    setCastProgress({ done: 0, total: units.length, failed });
    for (const { h, body, part } of units) {
      const title = castTitleFor(h) + (part ? ` — Part ${part}` : '');
      // Shortforms are ALWAYS vertical, whatever the Aspect picker says — a
      // 16:9 shortform is a wasted (paid) render. Avatar V has no 1:1 — fall
      // back to 16:9 (Studio does the same).
      const picked = h.channel === 'shortform' ? '9:16' : (castAspect !== 'auto' ? castAspect : '16:9');
      const aspect = (picked === '1:1' && castEngine === 'avatar_v') ? '16:9' : picked;
      try {
        const beforeRes = await listVideos(avatar._token).catch(() => ({ videos: [] }));
        const before = new Set((beforeRes.videos || []).map((v) => v.id));
        await generateVideo(body, {
          token: avatar._token, avatarId: avatar.id, title,
          aspectRatio: aspect, engine: castEngine, expressiveness: castExpr,
          resolution: castIsHedra ? castEffRes : undefined,
          hedra: castIsHedra && castHedraOpt.default_direction ? hedraBody({ direction: castHedraOpt.default_direction }) : undefined,
          motionPrompt: castIsHedra ? deliveryText : buildMotionPrompt(deliveryText), // Hedra: only the Delivery text
          deliveryLabel: castCustom.trim() ? 'Custom' : (castDelivery[0].toUpperCase() + castDelivery.slice(1)),
          deliveryPrompt: deliveryText || null,
        });
        const afterRes = await listVideos(avatar._token).catch(() => ({ videos: [] }));
        const fresh = (afterRes.videos || []).find((v) => !before.has(v.id));
        if (fresh) { try { await api.castUpsert(clientId, fresh.id, title, h.job_number || undefined, h.id, part); } catch { /* mirror best-effort */ } }
        done++;
      } catch (e) {
        failed.push({ title, error: e.message || 'render failed' });
      }
      setCastProgress({ done, total: units.length, failed: [...failed] });
    }
    setBatchBusy(false);
    setBatchMsg(`Queued ${done} of ${units.length} cast${units.length > 1 ? 's' : ''}. Track them in Studio.`);
    if (!failed.length) { setCastOpen(false); setSelected(new Set()); }
    await refreshHistory();
  };

  const APPROVAL_LABEL = { pending: 'pending approval', changes_requested: 'changes added', changes_completed: 'changes verified', approved: 'approved', approved_with_changes: 'approved w/ changes', in_production: 'in production' };
  const PRODUCTION_LABEL = { casting: 'production – casting', episode: 'production – episode', ready_to_distribute: 'ready to distribute', scheduled: 'scheduled to post' };
  // Put the client's submitted takes into the episode: reuse the episode linked
  // to this longform (or create it), fill Part 1/2/3 from the part takes with the
  // video kept, then open it in Episodes.
  const buildFromRecording = async (h) => {
    const rec = ugcByScript[h.id];
    const parts = rec ? rec.steps.filter((s) => s.kind === 'part') : [];
    if (!parts.length || parts.some((s) => !s.take)) { setErr('The client has not recorded every part yet.'); return; }
    setUgcBusy(h.id); setErr('');
    try {
      const eps = await epApi.list(clientId);
      const list = Array.isArray(eps) ? eps : (eps && eps.episodes) || [];
      let target = list.find((e) => e.script_id === h.id);
      if (target && !window.confirm(`"${target.title}" already exists. Replace its main recording with the client's recording?`)) { setUgcBusy(null); return; }
      if (!target) target = await epApi.create(clientId, scriptEpLabel(h), (h.topic && h.topic.trim()) || undefined, h.job_number || undefined, h.id);
      for (let i = 0; i < parts.length; i++) {
        setBatchMsg(`Converting the client's recording — part ${i + 1} of ${parts.length}…`);
        await epApi.useUgc(clientId, target.id, parts[i].take.id, slotForPart(i + 1));
      }
      setBatchMsg(`Client's recording added to ${scriptEpLabel(h)}.`);
      await refreshHistory();
      if (onOpenEpisode) onOpenEpisode(clientId, target.id);
    } catch (e) { setErr(e.message); setBatchMsg(''); }
    finally { setUgcBusy(null); }
  };

  // Avatar vs client-recorded applies to the whole episode set (server mirrors it across the batch).
  const changeProductionMode = async (h, mode) => {
    if (!mode || mode === (h.production_mode || 'avatar')) return;
    try { await api.setProductionMode(clientId, h.id, mode); await refreshHistory(); } catch (e) { setErr(e.message); }
  };
  const remove  = async (sid) => { try { await api.deleteScript(clientId, sid); await refreshHistory(); } catch (e) { setErr(e.message); } };
  // Opens the send-for-approval modal (email + note) for this script.
  const sendApproval = (sid) => {
    setErr('');
    const s = history.find((x) => x.id === sid) || results.find((x) => x.id === sid) || { id: sid };
    setSendScript(s);
  };
  // "Send to client to record": email with a link to their portal's Record section.
  const doSendRecord = async (email, note) => {
    if (!recordFor) return;
    setSendingRecord(true); setErr('');
    try {
      const r = await api.sendRecordRequest(clientId, recordFor.id, email || undefined, note || undefined);
      setRecordFor(null);
      if (r && r.email && r.email.sent) {
        setBatchMsg(`Record request sent to ${r.to}.` + (r.portal ? '' : ' Note: this client has no portal login yet — create one (Settings → Users) or the link won’t work.'));
      } else {
        setErr('Email not sent: ' + ((r && r.email && r.email.error) || 'unknown') + (r && r.link ? ` (portal link: ${r.link})` : ''));
      }
    } catch (e) { setErr(e.message); }
    finally { setSendingRecord(false); }
  };

  // Called by the modal's Send with the entered email + note (note goes into the email).
  const doSendApproval = async (email, note) => {
    if (!sendScript) return;
    setSendingApproval(true); setErr('');
    try {
      const r = await api.sendScriptApproval(clientId, sendScript.id, email || undefined, note || undefined);
      setSendScript(null);
      if (!(r && r.email && r.email.sent)) {
        setErr('Marked pending — email not sent: ' + ((r && r.email && r.email.error) || 'unknown') + (r && r.approval_link ? ' (link: ' + r.approval_link + ')' : ''));
      }
      await refreshHistory();
    } catch (e) { setErr(e.message); }
    finally { setSendingApproval(false); }
  };
  const copy    = (text) => { try { navigator.clipboard.writeText(text); } catch { /* noop */ } };
  const download = (h) => {
    try {
      const name = ((h.topic || h.channel || 'script').replace(/[^\w-]+/g, '_')).slice(0, 40) + '-' + h.id + '.txt';
      const blob = new Blob([String(h.body || '')], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { /* noop */ }
  };
  const openEdit = (h) => { setNoteMsg(''); setEditing(h); setEditBody(h.body || ''); setEditTitle(h.title || ''); setEditDesc(h.description || ''); setEditHashtags(h.hashtags || ''); setEditJob(h.job_number || ''); setEditEpisode(h.episode_number || ''); setRevisePrompt(''); setReviseNote(''); setErr(''); };

  // Deep-open from the alerts inbox: open the editor for a specific script once
  // this client's history has loaded (App has already set the active client).
  useEffect(() => {
    if (!scriptRequest || scriptRequest.openId == null) return;
    const h = history.find((x) => x.id === scriptRequest.openId);
    if (!h) return; // history not loaded yet — re-runs when it arrives
    openEdit(h);
    if (onScriptRequestConsumed) onScriptRequestConsumed();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scriptRequest, history]);
  // Client change requests shown in the edit screen. The client's note lives on the
  // batch anchor (longform); read it fresh from history so it follows the whole episode.
  const [doneNotes, setDoneNotes] = useState(() => new Set());
  const [noteMsg, setNoteMsg] = useState('');
  const clientChanges = React.useMemo(() => {
    if (!editing) return null;
    const rows = editing.batch_id ? history.filter((x) => x.batch_id === editing.batch_id) : history.filter((x) => x.id === editing.id);
    const holder = rows.find((x) => (x.approval_annotations || x.approval_comment) && ['changes_requested', 'approved_with_changes', 'changes_completed'].includes(x.approval_status));
    if (!holder) return null;
    let general = '', notes = [];
    try { const j = JSON.parse(holder.approval_annotations || 'null'); if (j) { general = j.general || ''; notes = Array.isArray(j.notes) ? j.notes : []; } } catch { /* plain comment */ }
    if (!notes.length) general = holder.approval_comment || '';
    const partOf = (n) => rows.find((x) => x.id === n.script_id) || rows.find((x) => x.channel === n.channel && (x.variant || null) === (n.variant || null)) || null;
    const numbered = notes.map((n, i) => ({ ...n, num: i + 1, target: partOf(n) }));
    return { holder, general, notes: numbered, status: holder.approval_status, by: holder.approval_by };
  }, [editing, history]);
  // Permanent history of every set of notes the client has sent for this episode.
  const [noteHistory, setNoteHistory] = useState([]);
  useEffect(() => {
    setNoteHistory([]);
    if (!editing || !clientId) return undefined;
    let live = true;
    api.scriptNoteHistory(clientId, editing.id).then((r) => { if (live && Array.isArray(r)) setNoteHistory(r); }).catch(() => {});
    return () => { live = false; };
  }, [editing && editing.id, clientId]);
  const partLabelOf = (n) => (n.channel === 'longform' ? 'Longform' : n.channel === 'shortform' ? `Shortform ${n.variant || ''}`.trim() : (n.channel || 'Script'));
  const findNote = (n) => {
    const ta = editBodyRef.current; const r = locateQuote(editBody, n.quote);
    if (!ta) return;
    if (!r) { setNoteMsg('That passage isn’t in the script any more — it may already be changed.'); return; }
    setNoteMsg('');
    ta.focus(); ta.setSelectionRange(r[0], r[1]);
    ta.scrollTop = Math.max(0, (r[0] / Math.max(1, editBody.length)) * ta.scrollHeight - ta.clientHeight / 2);
  };
  const gotoPart = (n) => {
    if (!n.target) return;
    if (editing && editBody !== (editing.body || '') && !window.confirm('Switch parts? Unsaved edits to this part will be lost.')) return;
    openEdit(n.target);
  };
  const toggleNoteDone = (id) => setDoneNotes((cur) => { const nx = new Set(cur); if (nx.has(id)) nx.delete(id); else nx.add(id); return nx; });
  const swapChoices = React.useMemo(() => {
    const nums = new Set(history.filter((h) => h.status !== 'archived' && !h.aired).map((h) => String(h.episode_number || '').trim().replace(/^E/i, '')).filter(Boolean));
    return [...nums].sort((x, y) => Number(x) - Number(y));
  }, [history]);
  useEffect(() => {
    setSwapPreview(null); setSwapErr('');
    if (!swapOpen || !swapA || !swapB || swapA === swapB) return undefined;
    let live = true;
    api.swapEpisodes(clientId, swapA, swapB, true).then((r) => { if (live) setSwapPreview(r); }).catch((e) => { if (live) setSwapErr(e.message); });
    return () => { live = false; };
  }, [swapOpen, swapA, swapB, clientId]);
  const runSwap = async () => {
    setSwapBusy(true); setSwapErr('');
    try {
      const r = await api.swapEpisodes(clientId, swapA, swapB, false, swapReason.trim());
      await refreshHistory();
      setSwapOpen(false); setSwapA(''); setSwapB(''); setSwapReason('');
      setBatchMsg(`Swapped E${swapA} and E${swapB}.${r.unpaired && r.unpaired.length ? ' Some pieces had no match on the other episode and kept their air dates.' : ''}`);
    } catch (e) { setSwapErr(e.message); } finally { setSwapBusy(false); }
  };
  useEffect(() => {
    setHoldPreview(null); setHoldErr('');
    if (!holdOpen || !holdEp) return undefined;
    let live = true;
    api.holdEpisode(clientId, holdEp, { preview: true }).then((r) => { if (live) setHoldPreview(r); }).catch((e) => { if (live) setHoldErr(e.message); });
    return () => { live = false; };
  }, [holdOpen, holdEp, clientId]);
  const runHold = async () => {
    setHoldBusy(true); setHoldErr('');
    try {
      const r = await api.holdEpisode(clientId, holdEp, { until: holdUntil || null, note: holdReason.trim() });
      await refreshHistory();
      setHoldOpen(false); setHoldEp(''); setHoldUntil(''); setHoldReason('');
      setBatchMsg(`E${r.ep} is on hold${r.until ? ` until ${fmtAir(r.until)}` : ''}.${r.shifts && r.shifts.length ? ` ${r.shifts.length} later episode${r.shifts.length === 1 ? '' : 's'} moved up one number.` : ''}`);
    } catch (e) { setHoldErr(e.message); } finally { setHoldBusy(false); }
  };
  const resumeHeld = async (hold) => {
    if (!window.confirm(`Bring “${hold.topic || 'this episode'}” back now? It takes the next free episode number at the end of the queue.`)) return;
    try {
      const r = await api.resumeHold(clientId, hold.id);
      setBatchMsg(`Back from hold as E${r.ep}.`);
      await refreshHistory();
      setTimeout(refreshHistory, 15000);
    } catch (e) { setErr(e.message); }
  };
  const changeHoldDate = async (hold, until) => {
    try { await api.setHoldUntil(clientId, hold.id, until); await refreshHistory(); } catch (e) { setErr(e.message); }
  };
  const saveEdit = async () => {
    try {
      const payload = { body: editBody, title: editTitle, description: editDesc, hashtags: editHashtags.trim() || null, job_number: editJob.trim() || null, episode_number: editEpisode.trim() || null };
      // Only an actual edit of the script text counts as "applying the client's changes". Saving just an
      // episode #, job #, title, description or hashtags must never touch the approval state or hide the
      // client's notes (that is how Flooring Liquidators EP18's notes disappeared on 2026-10-15).
      const textChanged = !!editing && editBody !== (editing.body || '');
      if (editing && editing.approval_status === 'approved_with_changes') {
        // The client already approved — applying their changes stamps "verified" but keeps the green approval.
        if (textChanged) payload.changes_verified = true;
      } else if (editing && editing.approval_status === 'changes_requested') {
        if (textChanged) payload.approval_status = 'changes_completed';
      }
      // Once the client approves, the approval stands even after edits (2026-11-30).
      // The server keeps the earlier wording (prev_body) so the change still shows highlighted.
      const saved = await api.updateScript(clientId, editing.id, payload);
      setEditing(null); await refreshHistory();
      const msg = [];
      if (saved && saved.renumbered) msg.push(`Moved E${saved.renumbered.from} to E${saved.renumbered.to} across every format.${saved.renumbered.publishedKeepsOldNumber ? ' Anything already published keeps its old number on YouTube and podcast apps.' : ''}`);
      if (saved && saved.follow) {
        if (saved.follow.updated.length) msg.push(`${saved.follow.updated.length} shortform${saved.follow.updated.length === 1 ? '' : 's'} updated from the longform.`);
        if (saved.follow.flagged.length) msg.push(`${saved.follow.flagged.length} need${saved.follow.flagged.length === 1 ? 's' : ''} review.`);
      }
      setBatchMsg(msg.join(' '));
    } catch (e) { setErr(e.message); }
  };
  const reviseWithClaude = async () => {
    if (!revisePrompt.trim() || !editing) return;
    setRevising(true); setErr(''); setReviseNote('');
    try {
      const out = await api.reviseScript(clientId, editing.id, revisePrompt.trim(), provider);
      const revised = (out && (out.body || out.revised || out.text)) || (typeof out === 'string' ? out : '');
      if (revised && revised.trim()) {
        setEditBody(revised.trim());
        setReviseNote(`${provider === 'openai' ? 'ChatGPT' : 'Claude'} revised the draft — review and Save to keep it.`);
        setRevisePrompt('');
      } else {
        setErr('Claude returned an empty revision. Try rephrasing your instruction.');
      }
    } catch (e) { setErr(e.message || 'Revision failed.'); }
    finally { setRevising(false); }
  };
  const labelFor = (k) => (channels.find(c => c.key === k) || {}).label || k;

  // Group history by TOPIC — each topic is a collapsible card you click to open
  // and see every script composed on it. Entries with no topic group together.
  // One approval per episode batch: the shortforms + blog are cut from the
  // longform and ride on its approval (the server mirrors every approval change
  // across the batch), so only the longform carries approval controls.
  const batchesWithLongform = React.useMemo(
    () => new Set(history.filter((x) => x.channel === 'longform' && x.batch_id).map((x) => x.batch_id)),
    [history]
  );
  const ridesOnLongform = (h) => h.channel !== 'longform' && !!h.batch_id && batchesWithLongform.has(h.batch_id);

  // Translate to Spanish: duplicates the WHOLE set (every part of the batch) as a
  // new Spanish set with its own approval. The English scripts are never changed.
  const [translatingId, setTranslatingId] = useState(null);
  const translateToSpanish = async (h) => {
    const set = h.batch_id ? history.filter((x) => x.batch_id === h.batch_id && x.status !== 'archived') : [h];
    if (!window.confirm(`Translate ${set.length > 1 ? `this whole set (${set.length} scripts)` : 'this script'} into Spanish?\n\nThis makes a separate Spanish set, marked “Translated to Spanish”, with its own approval. The English scripts aren’t changed.`)) return;
    setTranslatingId(h.id); setErr(''); setBatchMsg('Translating to Spanish…');
    try {
      let out;
      try { out = await api.translateScript(clientId, h.id); }
      catch (e) {
        if (e.message !== 'already_translated') throw e;
        if (!window.confirm('A Spanish translation of this set already exists. Make another copy?')) { setBatchMsg(''); return; }
        out = await api.translateScript(clientId, h.id, true);
      }
      const over = (out.scripts || []).filter((s) => s.over_cap);
      setBatchMsg(`Spanish translation created — ${out.scripts.length} script${out.scripts.length === 1 ? '' : 's'}, marked ES. Review, then send for approval.`
        + (over.length ? ` Note: ${over.map((s) => labelFor(s.channel)).join(', ')} ran over the character limit — trim before casting.` : ''));
      await refreshHistory();
    } catch (e) { setBatchMsg(''); setErr('Translation failed: ' + (e.message || e)); }
    finally { setTranslatingId(null); }
  };

  // History cards: one per episode number (so changing a script's Episode #
  // moves it to that episode's card); scripts with no episode # group by topic.
  const groupedHistory = React.useMemo(() => {
    const groups = new Map();
    for (const h of history) {
      const t = (h.topic && h.topic.trim()) ? h.topic.trim() : '';
      const ep = String(h.episode_number || '').trim().replace(/^E/i, '');
      const key = h.hold_id ? 'hold:' + h.hold_id : (ep ? 'ep:' + ep.toLowerCase() : (t ? 'topic:' + t.toLowerCase() : 'untitled'));
      if (!groups.has(key)) groups.set(key, { key, ep, epLabel: ep ? 'E' + ep + ' - ' : '', topics: [], date: h.created_at, items: [], hold: h.hold_id ? (holds.find((x) => x.id === h.hold_id) || { id: h.hold_id }) : null, air: null });
      const g = groups.get(key);
      g.items.push(h);
      if (!g.air && h.air_estimate) g.air = h.air_estimate;
      if (t && !g.topics.some((x) => x.toLowerCase() === t.toLowerCase())) g.topics.push(t);
      if (h.created_at && (!g.date || h.created_at > g.date)) g.date = h.created_at;
    }
    // Within a card: LF on top, then SF1, SF2…, TV/Radio, Blog (a translation
    // sits right after its original, by id).
    const chOrder = { longform: 0, shortform: 1, tvradio: 2, blog: 3 };
    for (const g of groups.values()) {
      g.items.sort((a, b) => ((chOrder[a.channel] ?? 9) - (chOrder[b.channel] ?? 9)) || ((a.variant || 1) - (b.variant || 1)) || (a.id - b.id));
      g.topic = g.topics.join(' / ') || 'Untitled topic';
      // Rename/delete-by-topic act on every script with that topic, so only
      // offer rename when this card holds all of them (one topic, no spill
      // into another episode's card).
      g.canRename = g.topics.length === 1 && history.every((x) => (x.topic || '').trim().toLowerCase() !== g.topics[0].toLowerCase() || g.items.includes(x));
    }
    // Numbered episodes highest first (E10, E2, E1); anything with no number after them, newest first.
    const epNum = (g) => { const n = parseInt(g.ep, 10); return Number.isNaN(n) ? -1 : n; };
    // On-hold cards sit after everything else.
    return [...groups.values()].sort((a, b) => (Number(!!a.hold) - Number(!!b.hold)) || (epNum(b) - epNum(a)) || (a.ep ? 0 : (b.date || '').localeCompare(a.date || '')));
  }, [history, holds]);
  // Aired episodes drop into the archive section at the bottom; a card only
  // counts once it has a number, so unnumbered one-off scripts stay put.
  const airedCard = (g) => !!g.ep && g.items.some((h) => h.aired);
  const airedCount = groupedHistory.filter(airedCard).length;
  const shownGroups = groupedHistory.filter((g) => !airedCard(g));

  if (loading) {
    return <div className="v-pad fade-in"><div className="mono">Loading clients from the API…</div></div>;
  }

  if (!clients.length) {
    return (
      <div className="v-pad fade-in">
        <div style={{ fontFamily: 'var(--f-display)', fontSize: 24, fontStyle: 'italic', marginBottom: 8 }}>no clients yet</div>
        <div className="mono">The API returned no clients. Create one first, then come back to generate scripts.</div>
        {err && <div className="mono" style={{ color: 'var(--err)', marginTop: 12 }}>{err}</div>}
      </div>
    );
  }

  return (
    <div className="fade-in rail-320" style={{ display: 'grid', gridTemplateColumns: '1fr 320px', height: '100%', minHeight: 0 }}>
      {/* —— center: generator + results + history —— */}
      <div style={{ overflow: 'auto', padding: 'var(--pad)' }}>
        <div ref={topRef} />
        {onBackToStudio && <button className="btn sm" style={{ marginBottom: 10 }} onClick={onBackToStudio}><Icon name="arrow-l" size={12} /> Studio</button>}
        <div className="label">SCRIPTS · CLAUDE</div>
        <h1 style={{ fontFamily: 'var(--f-display)', fontSize: 34, letterSpacing: '-0.01em', margin: '6px 0 18px' }}>
          Generate <em style={{ color: 'var(--accent)' }}>copy</em> from the brief.
        </h1>

        {err && (
          <div className="card card-pad" style={{ borderColor: 'var(--err)', marginBottom: 16 }}>
            <span className="mono" style={{ color: 'var(--err)' }}>{err}</span>
          </div>
        )}

        {/* generation type */}
        <div className="label" style={{ marginBottom: 8 }}>GENERATE</div>
        <div className="row" style={{ gap: 8, marginBottom: 18, flexWrap: 'wrap' }}>
          {GENERATION_PRESETS.map((p) => (
            <button key={p.key} onClick={() => setPreset(p.key)} className="btn sm"
              style={{
                display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2,
                padding: '9px 14px', height: 'auto', minWidth: 150, textAlign: 'left',
                background: preset === p.key ? 'var(--surface-2)' : 'transparent',
                borderColor: preset === p.key ? 'var(--accent)' : 'var(--border)',
                color: preset === p.key ? 'var(--text)' : 'var(--text-2)',
              }}>
              <span style={{ fontWeight: 700 }}>
                {preset === p.key && <Icon name="check" size={12} style={{ color: 'var(--accent)' }} />} {p.label}
              </span>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-4)', fontWeight: 400 }}>{p.desc}</span>
            </button>
          ))}
        </div>

        {/* topic + extra */}
        <div className="row" style={{ gap: 10, marginBottom: 12, alignItems: 'flex-end' }}>
          <div style={{ flex: 1 }}>
            <div className="label" style={{ marginBottom: 8 }}>TOPIC</div>
            <input className="textarea" value={topic} onChange={(e) => setTopic(e.target.value)}
              placeholder="e.g. why discipline beats motivation"
              style={{ minHeight: 0, height: 44, fontSize: 15, width: '100%' }} />
          </div>
          <div style={{ flex: '0 0 130px' }}>
            <div className="label" style={{ marginBottom: 8 }}>JOB #</div>
            <input className="textarea" value={jobNumber} onChange={(e) => setJobNumber(e.target.value)}
              placeholder="e.g. 1042"
              style={{ minHeight: 0, height: 44, fontSize: 15, width: '100%' }} />
          </div>
          <div style={{ flex: '0 0 110px' }}>
            <div className="label" style={{ marginBottom: 8 }}>EPISODE #</div>
            <input className="textarea" value={episodeNumber} onChange={(e) => setEpisodeNumber(e.target.value)}
              placeholder="e.g. 1"
              style={{ minHeight: 0, height: 44, fontSize: 15, width: '100%' }} />
          </div>
          <div style={{ flex: '0 0 140px' }}>
            <div className="label" style={{ marginBottom: 8 }}>MODEL</div>
            <select value={provider} onChange={(e) => setProvider(e.target.value)}
              style={{ minHeight: 0, height: 44, fontSize: 15, width: '100%', background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', font: 'inherit', padding: '0 10px' }}>
              <option value="claude">Claude</option>
              <option value="openai">ChatGPT</option>
            </select>
          </div>
        </div>

        {/* episode shape: parts + who delivers it */}
        <div className="row" style={{ gap: 10, marginBottom: 12, alignItems: 'flex-end' }}>
          {chosen.includes('longform') && (
            <div style={{ flex: '0 0 200px' }}>
              <div className="label" style={{ marginBottom: 8 }}>LONGFORM PARTS</div>
              <select value={lfParts} onChange={(e) => setLfParts(Number(e.target.value))}
                title="Each part is a full 5–6 minute longform, cast or recorded separately (Part 1 → Main recording, Part 2 → Part 2, Part 3 → Part 3)."
                style={{ minHeight: 0, height: 44, fontSize: 15, width: '100%', background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', font: 'inherit', padding: '0 10px' }}>
                <option value={1}>1 part (5–6 min)</option>
                <option value={2}>2 parts (10–12 min)</option>
                <option value={3}>3 parts (15–18 min)</option>
              </select>
            </div>
          )}
          <div style={{ flex: '0 0 240px' }}>
            <div className="label" style={{ marginBottom: 8 }}>PRODUCTION</div>
            <select value={prodMode} onChange={(e) => setProdMode(e.target.value)}
              title="Avatar: cast to the client's twin. Client records: the client films or voices the script themselves in their portal."
              style={selectStyle}>
              {PRODUCTION_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
          </div>
        </div>

        <div className="label" style={{ marginBottom: 8 }}>EXTRA DIRECTION (optional)</div>
        <textarea className="textarea" value={extra} onChange={(e) => setExtra(e.target.value)}
          placeholder="Any angle, offer, or detail to steer this batch…"
          style={{ minHeight: 70, fontSize: 14, marginBottom: 14 }} />

        <div className="row" style={{ gap: 10, marginBottom: 28 }}>
          <button className="btn primary lg" onClick={() => generate()} disabled={busy || !chosen.length}
            style={{ opacity: (busy || !chosen.length) ? 0.5 : 1 }}>
            {busy ? <>Generating…</> : <><Icon name="sparkle" size={14} /> Generate {chosenScriptCount || ''} script{chosenScriptCount === 1 ? '' : 's'}</>}
          </button>
          <button className="btn" onClick={() => setManualOpen(o => !o)}>
            <Icon name="doc" size={13} /> Write your own
          </button>
        </div>

        {/* manual entry */}
        {manualOpen && (
          <div className="card card-pad" style={{ marginBottom: 28 }}>
            <div className="label" style={{ marginBottom: 10 }}>ADD YOUR OWN SCRIPT</div>
            <div className="row" style={{ gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
              {channels.map(c => (
                <button key={c.key} onClick={() => setManualChannel(c.key)} className="btn sm"
                  style={{
                    background: manualChannel === c.key ? 'var(--surface-2)' : 'transparent',
                    borderColor: manualChannel === c.key ? 'var(--accent)' : 'var(--border)',
                    color: manualChannel === c.key ? 'var(--text)' : 'var(--text-2)'
                  }}>{c.label}</button>
              ))}
            </div>
            <input className="textarea" value={manualTopic} onChange={(e) => setManualTopic(e.target.value)}
              placeholder="Topic (optional)" style={{ minHeight: 0, height: 40, fontSize: 14, marginBottom: 8 }} />
            <textarea ref={manualBodyRef} className="textarea" value={manualBody} onChange={(e) => setManualBody(e.target.value)}
              placeholder="Paste or write the script…" style={{ minHeight: 120, fontSize: 14 }} />
            <ExpressionTags value={manualBody} onChange={setManualBody} textareaRef={manualBodyRef} />
            <button className="btn primary" onClick={addManual} disabled={busy || !manualBody.trim()}
              style={{ marginTop: 10, opacity: (busy || !manualBody.trim()) ? 0.5 : 1 }}>
              <Icon name="plus" size={13} /> Save script
            </button>
          </div>
        )}

        {/* results */}
        {results.length > 0 && (
          <>
            <div className="label" style={{ marginBottom: 12 }}>THIS BATCH</div>
            <div className="col" style={{ gap: 12, marginBottom: 28 }}>
              {results.map(s => (
                <ResultCard key={s.id} script={s} label={labelFor(s.channel)}
                  onCopy={() => copy(s.body)}
                  onDownload={() => download(s)}
                  onEdit={() => openEdit(s)}
                  onSend={() => sendApproval(s.id)}
                  onCast={onCastScript && !isUgc(s) ? (body, part) => onCastScript(clientId, body, castTitleFor(s) + (part ? ` — Part ${part}` : ''), s.job_number, s.id, s.channel, part) : null}
                  onDelete={() => {
                    if (window.confirm(`Delete this ${labelFor(s.channel)} script? This can’t be undone.`)) {
                      setResults((r) => r.filter((x) => x.id !== s.id));
                      remove(s.id);
                    }
                  }} />
              ))}
            </div>
          </>
        )}

        {/* history */}
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12, alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div className="label">HISTORY</div>
          <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            {batchMsg && <span className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>{batchMsg}</span>}
            {selected.size > 0 && (
              <>
                <button className="btn primary sm" disabled={batchBusy} onClick={openCastModal} style={{ opacity: batchBusy ? 0.6 : 1 }}>
                  <Icon name="sparkle" size={12} /> {batchBusy ? 'Casting…' : `Cast selected (${selected.size})`}
                </button>
                <button className="btn sm" disabled={batchBusy} onClick={() => setSelected(new Set())}>Clear</button>
              </>
            )}
            {swapChoices.length > 1 && <button className="btn sm" onClick={() => setSwapOpen(true)}>Swap episodes</button>}
            {swapChoices.length > 0 && <button className="btn sm" onClick={() => setHoldOpen(true)} title="Pause an episode for later — later episodes move up a number">Put on hold</button>}
            <span className="mono">{history.length} on file</span>
          </div>
        </div>
        <div className="col" style={{ gap: 20 }}>
          {[...shownGroups, ...(showAired ? groupedHistory.filter(airedCard) : [])].map(g => {
            const open = expandedTopic === g.key;
            return (
            <div key={g.key} className="card" style={{ overflow: 'hidden' }}>
              <button onClick={() => setExpandedTopic(open ? null : g.key)}
                style={{ width: '100%', display: 'flex', gap: 10, alignItems: 'center', padding: '12px 14px', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', color: 'var(--text)' }}>
                <Icon name="arrow-r" size={13} style={{ color: 'var(--text-4)', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }} />
                <span style={{ fontSize: 14, fontWeight: 600, flex: 1, display: 'flex', alignItems: 'center', gap: 8 }}>
                  {g.epLabel}{g.topic}
                  {g.hold && <span className="mono" style={{ fontSize: 11, color: 'var(--warn)', border: '1px solid var(--warn)', borderRadius: 4, padding: '1px 5px', fontWeight: 600 }}>ON HOLD{g.hold.from_ep ? ` (was E${g.hold.from_ep})` : ''} · {g.hold.hold_until ? `back ${fmtAir(g.hold.hold_until)}` : 'no return date'}</span>}
                  <span style={{ display: 'inline-flex', gap: 3 }}>
                    {[...new Set(g.items.map((i) => i.channel))].map((ch) => (
                      <span key={ch} title={labelFor(ch)} style={{ width: 8, height: 8, borderRadius: 4, background: chColor(ch), display: 'inline-block' }} />
                    ))}
                  </span>
                  {g.canRename && (
                    <span className="icon-btn" title="Rename topic group" role="button"
                      onClick={(e) => { e.stopPropagation(); setRenamingTopic({ from: g.topic, to: g.topic }); }}>
                      <Icon name="sliders" size={12} />
                    </span>
                  )}
                  <span className="icon-btn" title="Download this topic as a .zip" role="button"
                    onClick={(e) => { e.stopPropagation(); archiveTopicGroup(g); }}>
                    <Icon name="download" size={12} />
                  </span>
                  <span className="icon-btn" title="Delete all scripts in this topic" role="button"
                    style={{ color: 'var(--accent)' }}
                    onClick={(e) => { e.stopPropagation(); deleteTopicGroup(g); }}>
                    <Icon name="close" size={12} />
                  </span>
                </span>
                <span className="mono" style={{ color: 'var(--text-4)', fontSize: 12 }}>{g.air ? <span title="Expected air date (from the Planner, or projected from the cadence)">airs {airLabel(g.air)} · </span> : null}{g.date ? String(g.date).slice(0, 10) : ''} · {g.items.length} {g.items.length === 1 ? 'script' : 'scripts'}</span>
              </button>
              {open && (
              <div className="col" style={{ gap: 8, padding: '0 14px 14px' }}>
                {g.hold && (
                  <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '8px 10px', border: '1px dashed var(--warn)', borderRadius: 'var(--r-md)' }}>
                    {g.hold.note && <div style={{ width: '100%', fontSize: 12.5, color: 'var(--text-2)' }}><strong>Reason:</strong> {g.hold.note}{g.hold.held_by ? ` (${g.hold.held_by})` : ''}</div>}
                    <span style={{ fontSize: 12.5, color: 'var(--text-2)' }}>On hold. Comes back automatically on</span>
                    <input type="date" className="input" value={g.hold.hold_until || ''} onChange={(e) => changeHoldDate(g.hold, e.target.value)} style={{ ...inputStyle, padding: '4px 8px' }} />
                    <span style={{ fontSize: 12.5, color: 'var(--text-3)' }}>(leave blank to keep it until you resume it)</span>
                    <button className="btn sm" style={{ marginLeft: 'auto' }} onClick={() => resumeHeld(g.hold)}><Icon name="play" size={12} /> Resume now</button>
                  </div>
                )}
                {g.items.map(h => (
            <div key={h.id} className="col" style={{ padding: 12, border: '1px solid var(--border)', borderRadius: 'var(--r-md)', background: 'var(--surface)', gap: 10, ...chStripe(h.channel) }}>
              <div style={{ minWidth: 0 }}>
                <div className="row" style={{ gap: 8 }}>
                  <input type="checkbox" checked={selected.has(h.id)} onChange={() => toggleSel(h.id)}
                    onClick={(e) => e.stopPropagation()} title="Select for batch cast" style={{ cursor: 'pointer', flex: 'none' }} />
                  <span className="badge" style={chBadgeStyle(h.channel)}>{labelFor(h.channel)}</span>
                  {h.language === 'es' && (() => {
                    const src = h.source_script_id ? history.find((x) => x.id === h.source_script_id) : null;
                    return <span className="mono" title={src ? `Translated from: ${(src.title || src.topic || labelFor(src.channel)).trim()}` : 'Translated to Spanish'} style={{ fontSize: 11, color: 'var(--accent-2, #fbb033)', border: '1px solid var(--accent-2, #fbb033)', borderRadius: 4, padding: '1px 5px', fontWeight: 600 }}>ES · Translated to Spanish</span>;
                  })()}
                  {h.job_number && <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)', border: '1px solid var(--border)', borderRadius: 4, padding: '1px 5px' }}>Job {h.job_number}</span>}
                                    {h.status && h.status !== 'draft' && <span className="mono" style={{ color: h.status === 'approved' ? 'var(--ok)' : 'var(--text-4)' }}>{h.status}</span>}
                  {h.approval_status && h.approval_status !== 'none' && <span className="mono" style={{ color: (h.approval_status.startsWith('approved') || h.approval_status === 'in_production') ? 'var(--ok)' : h.approval_status === 'changes_completed' ? 'var(--text-2)' : h.approval_status === 'pending' ? 'var(--text-4)' : 'var(--accent)' }}>{(APPROVAL_LABEL[h.approval_status] || h.approval_status.replace(/_/g, ' '))}{(h.approval_status.startsWith('approved') || h.approval_status === 'in_production') && h.approval_by ? ' · by ' + h.approval_by : ''}{(h.approval_status.startsWith('approved') || h.approval_status === 'in_production') && h.approval_method ? ' · via ' + approvalMethodLabel(h.approval_method).toLowerCase() : ''}</span>}
                  {h.production_status && PRODUCTION_LABEL[h.production_status] && <span className="mono" style={{ color: 'var(--text-2)', border: '1px solid var(--border)', borderRadius: 4, padding: '1px 5px', fontSize: 11 }}>{PRODUCTION_LABEL[h.production_status]}</span>}
                  {h.qa_bypassed_by && <span className="mono" title="Created while the client brief was unverified" style={{ color: 'var(--warn)', border: '1px solid var(--warn)', borderRadius: 4, padding: '1px 5px', fontSize: 11 }}>⚠ brief unverified · bypassed by {h.qa_bypassed_by}</span>}
                  {(h.approval_sent_at || h.approval_approved_at || h.changes_verified_at) && (
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-4)' }}>
                      {h.approval_sent_at ? 'sent ' + String(h.approval_sent_at).slice(0, 10) : ''}
                      {h.approval_approved_at ? (h.approval_sent_at ? ' · ' : '') + (h.approval_status === 'approved_with_changes' ? 'approved by client ' : 'approved ') + fmtStamp(h.approval_approved_at) : ''}
                      {h.changes_verified_at ? ((h.approval_sent_at || h.approval_approved_at) ? ' · ' : '') + 'changes verified ' + fmtStamp(h.changes_verified_at) : ''}
                      {h.approval_approved_at && (!h.approval_status || h.approval_status === 'none' || h.approval_status === 'draft') && (
                        <span style={{ color: 'var(--warn)' }}>{' · approval reset '}{h.approval_updated_at ? fmtStamp(h.approval_updated_at) : ''}{' — not approved now'}</span>
                      )}
                    </span>
                  )}
                  {h.model === 'manual' && <span className="mono">manual</span>}
                </div>
                {h.channel === 'shortform' && h.follow_note && FOLLOW_NOTE[h.follow_note] && (
                  <div className="row" style={{ gap: 8, marginTop: 6, alignItems: 'flex-start' }}>
                    <span style={{ fontSize: 12, color: 'var(--warn)' }}>{FOLLOW_NOTE[h.follow_note]}</span>
                    <button className="btn sm" title="Dismiss" onClick={async () => { try { await api.updateScript(clientId, h.id, { follow_note: null }); await refreshHistory(); } catch (e) { setErr(e.message); } }}>×</button>
                  </div>
                )}
                {readAutoFix(h).map((f) => (
                  <div key={f.kind} className="row" style={{ gap: 8, marginTop: 6, alignItems: 'flex-start' }}>
                    <span style={{ fontSize: 12, color: f.fixed && !(f.backrefs && f.backrefs.length) && !f.note ? 'var(--ok)' : 'var(--warn)' }}>{autoFixText(f)}</span>
                    <button className="btn sm" title="Dismiss" onClick={async () => { try { await api.updateScript(clientId, h.id, { auto_fix_dismiss: f.kind }); await refreshHistory(); } catch (e) { setErr(e.message); } }}>×</button>
                  </div>
                ))}
                <div style={{ fontSize: 13, marginTop: 6, color: 'var(--text-2)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                  <strong>{epPrefix(h)}{typePrefix(h.channel, h.variant)}: {(h.title && h.title.trim()) || (h.topic && h.topic.trim()) || 'Untitled'} · </strong>{h.body}
                </div>
                {h.description && (
                  <div className="mono" style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--text-3)', marginTop: 6 }}>
                    {h.description}
                    <span style={{ color: 'var(--text-4)' }}> · {h.description.length}/500</span>
                  </div>
                )}
                {h.hashtags && SOCIAL_CHANNELS.has(h.channel) && (
                  <div className="mono" style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--accent)', marginTop: 4 }}>{h.hashtags}</div>
                )}
                <div className="mono" style={{ color: 'var(--text-4)', fontSize: 12, marginTop: 6 }}>
                  {charCount(h.body).toLocaleString()} chars · ~{readTime(h.body)} read
                  {h.channel === 'longform' && splitParts(h.body).length > 1 && (
                    <> · {splitParts(h.body).map((p, i) => `Part ${i + 1}: ${charCount(p).toLocaleString()}`).join(' / ')}</>
                  )}
                </div>
                {(h.approval_status === 'changes_requested' || h.approval_status === 'approved_with_changes' || h.approval_status === 'changes_completed') && h.approval_comment && (
                  <div className="mono" style={{ marginTop: 6, padding: '6px 8px', borderRadius: 6, background: 'var(--surface-2)', color: 'var(--text-2)', fontSize: 12, whiteSpace: 'pre-wrap' }}>
                    <span style={{ color: 'var(--accent)' }}>Client notes{h.approval_status === 'changes_completed' ? ' (changes verified — cleared when you resend)' : ''}:</span> {h.approval_comment}
                  </div>
                )}
                {(() => { let log = []; try { log = JSON.parse(h.approval_log || '[]'); } catch { log = []; } return log.length ? (
                  <div className="mono" style={{ marginTop: 6, fontSize: 11, color: 'var(--text-4)' }}>
                    <span style={{ color: 'var(--text-3)' }}>Approval log ({log.length}):</span>
                    {log.slice().reverse().map((e, k) => (<div key={k} style={{ marginTop: 2 }}>{fmtTs(e.sent_at)} &rarr; {e.email}{e.sent ? '' : <span style={{ color: 'var(--accent)' }}> &middot; not delivered</span>}</div>))}
                  </div>
                ) : null; })()}
                {diffOpen === h.id && h.prev_body && h.prev_body !== h.body && (
                  <ChangeHighlight prev={h.prev_body} next={h.body} />
                )}
              </div>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center', borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                <button className="btn sm" onClick={() => copy(h.body)}><Icon name="doc" size={12} /> Copy</button>
                <button className="btn sm" onClick={() => download(h)}><Icon name="download" size={12} /> Download</button>
                <button className="btn sm" onClick={() => openEdit(h)}><Icon name="sliders" size={12} /> Edit</button>
                <button className="btn sm" onClick={() => printScript(h, labelFor(h.channel))}><Icon name="doc" size={12} /> Print</button>
                {h.language !== 'es' && <button className="btn sm" disabled={!!translatingId} onClick={() => translateToSpanish(h)} title="Duplicate this whole set in Spanish, with its own approval"><Icon name="lang" size={12} /> {translatingId === h.id ? 'Translating…' : 'Translate to Spanish'}</button>}
                {!ridesOnLongform(h) && h.approval_status !== 'approved' && h.approval_status !== 'in_production' && <button className="btn sm" onClick={() => setApproval(h.id, 'approved', 'approved')}><Icon name="check" size={12} /> {h.channel === 'longform' && h.batch_id ? 'Mark episode approved' : 'Mark approved'}</button>}
                {!ridesOnLongform(h) && h.approval_status === 'approved' && <button className="btn sm" onClick={() => undoApproval(h.id)}><Icon name="arrow-l" size={12} /> Undo approve</button>}
                {!ridesOnLongform(h) && (h.approval_status === 'approved' || h.approval_status === 'approved_with_changes') && <button className="btn sm" onClick={() => setApproval(h.id, 'in_production', 'approved')}><Icon name="play" size={12} /> In production</button>}
                {!ridesOnLongform(h) && h.approval_status === 'changes_requested' && <button className="btn sm" onClick={() => setApproval(h.id, 'changes_completed')} style={{ borderColor: 'var(--warn)', color: 'var(--warn)' }}><Icon name="check" size={12} /> Changes verified</button>}
                {h.prev_body && h.prev_body !== h.body && <button className="btn sm" onClick={() => setDiffOpen(diffOpen === h.id ? null : h.id)}><Icon name="sliders" size={12} /> {diffOpen === h.id ? 'Hide changes' : 'Show changes'}</button>}
                {ridesOnLongform(h)
                  ? <span className="mono" style={{ fontSize: 11, color: 'var(--text-4)' }} title="Shortforms and the blog are cut from the longform, so the client approves the whole episode once, on the longform.">approval: with the longform</span>
                  : <button className="btn sm" onClick={() => sendApproval(h.id)}><Icon name="send" size={12} /> {h.approval_sent_at ? 'Resend for approval' : (h.language === 'es' ? 'Send Spanish set for approval' : (h.channel === 'longform' && h.batch_id ? 'Send episode for approval' : 'Send for approval'))}</button>}
                {!ridesOnLongform(h) && (
                  <select value={h.production_mode || 'avatar'} onChange={(e) => changeProductionMode(h, e.target.value)}
                    title="Who delivers this episode. Changing it applies to the longform and all its shortforms."
                    style={{ height: 28, fontSize: 12, background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', font: 'inherit', padding: '0 6px' }}>
                    {PRODUCTION_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </select>
                )}
                {isUgc(h) && h.channel === 'longform' && !ridesOnLongform(h) && (() => {
                  const rec = ugcByScript[h.id];
                  const parts = rec ? rec.steps.filter((s) => s.kind === 'part') : [];
                  const ready = parts.length > 0 && parts.every((s) => s.take);
                  const status = !rec ? 'not recorded yet'
                    : rec.submittedAt ? `submitted ${String(rec.submittedAt).slice(0, 10)}`
                    : `${rec.recorded} of ${rec.steps.length} recorded, not submitted`;
                  return (
                    <>
                      <span className="mono" style={{ fontSize: 11, color: rec && rec.submittedAt ? 'var(--ok)' : 'var(--text-3)' }}
                        title="The client records this episode in their portal (Record).">Client recording: {status}</span>
                      {!(rec && rec.submittedAt) && (
                        ['approved', 'approved_with_changes', 'in_production'].includes(h.approval_status)
                          ? <button className="btn sm" onClick={() => setRecordFor(h)}
                              title="Email the client a link to record this episode in their portal (Record).">
                              <Icon name="send" size={12} /> Send to client to record
                            </button>
                          : <span className="mono" style={{ fontSize: 11, color: 'var(--text-4)' }}
                              title="The episode appears in the client's Record section once the script is approved.">approve first, then send to record</span>
                      )}
                      {rec && rec.submittedAt && <UgcClipsPanel clientId={clientId} lf={h} history={history} onOpenEpisode={onOpenEpisode} />}
                      {ready && (
                        <button className="btn sm" disabled={ugcBusy === h.id} onClick={() => buildFromRecording(h)}
                          title="Put the client's part takes into the episode's Part 1/2/3 slots (video kept), then open it.">
                          <Icon name="play" size={12} /> {ugcBusy === h.id ? 'Converting…' : 'Build episode from recording'}
                        </button>
                      )}
                    </>
                  );
                })()}
                {isUgc(h) && ridesOnLongform(h) && <span className="mono" style={{ fontSize: 11, color: 'var(--gold-2)' }} title="The client records this episode in their portal, so there is nothing to cast.">{productionLabel(h)}</span>}
                {onCastScript && !isUgc(h) && (() => {
                  // A multi-part longform casts one part at a time (each part is its own render + episode slot).
                  const ps = h.channel === 'longform' ? splitParts(h.body) : [h.body];
                  return ps.length > 1
                    ? ps.map((pb, i) => <button key={i} className="btn sm" onClick={() => onCastScript(clientId, pb, `${castTitleFor(h)} — Part ${i + 1}`, h.job_number, h.id, h.channel, i + 1)}><Icon name="sparkle" size={12} /> Cast part {i + 1}</button>)
                    : <button className="btn sm" onClick={() => onCastScript(clientId, h.body, castTitleFor(h), h.job_number, h.id, h.channel)}><Icon name="sparkle" size={12} /> Cast</button>;
                })()}
                <button className="btn sm" onClick={() => archiveScript(h)} title="Download a .zip backup, then delete"><Icon name="download" size={12} /> Archive</button>
                <button className="btn sm" onClick={() => { if (window.confirm(`Delete this ${labelFor(h.channel)} script${h.topic ? ` — “${h.topic}”` : ''}? This can’t be undone.`)) remove(h.id); }} style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}><Icon name="close" size={12} /> Delete</button>
              </div>
            </div>
                ))}
              </div>
              )}
            </div>
            );
          })}
          {airedCount > 0 && (
            <button className="btn sm" onClick={() => setShowAired((v) => !v)} style={{ width: '100%', justifyContent: 'space-between' }}>
              <span>{showAired ? 'Hide' : 'Show'} archive / aired episodes ({airedCount})</span>
            </button>
          )}
          {history.length === 0 && <div className="mono" style={{ color: 'var(--text-4)' }}>No scripts yet for this client.</div>}
        </div>
      </div>

      {/* —— right rail: client + PAMW source of truth —— */}
      <div className="rail-aside-320" style={{ borderLeft: '1px solid var(--border)', padding: 'var(--pad)', overflow: 'auto' }}>
        <div className="label" style={{ marginBottom: 10 }}>CLIENT</div>
        <select value={clientId || ''} onChange={(e) => { const v = Number(e.target.value) || e.target.value; setClientId(v); onSelectClient && onSelectClient(v); }}
          className="textarea" style={{ minHeight: 0, height: 40, fontSize: 14, marginBottom: 22, width: '100%' }}>
          {clients.map(c => <option key={c.id} value={c.id}>{c.name || c.companyName || `Client ${c.id}`}</option>)}
        </select>

        <div className="label" style={{ marginBottom: 10 }}>CONTACT — SOURCE OF TRUTH</div>
        <div className="mono" style={{ color: 'var(--text-4)', marginBottom: 10 }}>generation must match these exactly</div>
        <div className="col" style={{ gap: 10, marginBottom: 22 }}>
          <Field label="Phone"   value={brief?.phone} />
          <Field label="Address" value={brief?.address} />
          <Field label="Mobile"  value={brief?.mobile} />
          <Field label="Website" value={brief?.website} link />
        </div>

        {/* Topics queue — manage the client's topic ideas here. "Use topic"
            preloads the generator on the left; generating removes it. */}
        {clientId != null && (
          <TopicsSection clientId={clientId} onSendTopicToScripts={applyTopicRequest} reloadSignal={topicsReload} sendLabel="Use topic" />
        )}
      </div>
      {renamingTopic && (
        <div onClick={() => setRenamingTopic(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(20,17,15,0.55)', display: 'grid', placeItems: 'center', padding: 24, zIndex: 100 }}>
          <div onClick={(e) => e.stopPropagation()} className="card card-pad" style={{ width: 'min(480px, 96vw)', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="label">RENAME TOPIC GROUP</div>
            <input className="textarea" autoFocus value={renamingTopic.to}
              onChange={(e) => setRenamingTopic({ ...renamingTopic, to: e.target.value })}
              onKeyDown={(e) => e.key === 'Enter' && saveTopicRename()}
              style={{ minHeight: 0, height: 40, fontSize: 15 }} />
            <div className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>Renames the topic on every script in this group.</div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 10 }}>
              <button className="btn sm" onClick={() => setRenamingTopic(null)}>Cancel</button>
              <button className="btn primary sm" onClick={saveTopicRename}><Icon name="check" size={13} /> Rename</button>
            </div>
          </div>
        </div>
      )}
      {editing && (
        <div onClick={() => setEditing(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(20,17,15,0.55)', display: 'grid', placeItems: 'center', padding: 24, zIndex: 100 }}>
          <div onClick={(e) => e.stopPropagation()} className="card card-pad" style={{ width: 'min(760px, 96vw)', maxHeight: '90vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="label">EDIT SCRIPT{editing.topic ? ' · ' + editing.topic : ''}</div>
              <button className="icon-btn" title="Close" onClick={() => setEditing(null)}><Icon name="close" size={14} /></button>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <input className="textarea" value={editTitle} onChange={(e) => setEditTitle(e.target.value)}
                placeholder="Title" style={{ minHeight: 0, height: 40, fontSize: 15, flex: 1 }} />
              <input className="textarea" value={editJob} onChange={(e) => setEditJob(e.target.value)}
                placeholder="Job #" style={{ minHeight: 0, height: 40, fontSize: 15, flex: '0 0 110px' }} />
              <input className="textarea" value={editEpisode} onChange={(e) => setEditEpisode(e.target.value)}
                placeholder="Episode #" style={{ minHeight: 0, height: 40, fontSize: 15, flex: '0 0 100px' }} />
            </div>
            <textarea value={editDesc} onChange={(e) => setEditDesc(e.target.value)} maxLength={500}
              placeholder="Description (max 500 characters)"
              style={{ minHeight: 64, resize: 'vertical', padding: 12, borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', font: 'inherit', fontSize: 13, lineHeight: 1.5 }} />
            <div className="mono" style={{ color: 'var(--text-4)', fontSize: 12, marginTop: -6 }}>{editDesc.length}/500</div>
            {editing && SOCIAL_CHANNELS.has(editing.channel) && (
              <input className="textarea" value={editHashtags} onChange={(e) => setEditHashtags(e.target.value)}
                placeholder="Social hashtags — e.g. #podcast #marketing #smallbusiness"
                style={{ minHeight: 0, height: 40, fontSize: 13, fontFamily: 'var(--f-mono)' }} />
            )}
            {clientChanges && (
              <div style={{ border: '1px solid var(--warn)', borderRadius: 'var(--r-sm)', padding: 12, background: 'var(--surface-2)' }}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <div className="label" style={{ color: 'var(--warn)' }}>CHANGES FROM CLIENT{clientChanges.by ? ' · ' + clientChanges.by : ''}</div>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-4)' }}>{clientChanges.status === 'changes_completed' ? 'changes verified — resend to clear' : 'cleared when you resend for approval'}</span>
                </div>
                {clientChanges.general && <div className="mono" style={{ fontSize: 12, color: 'var(--text-2)', whiteSpace: 'pre-wrap', marginBottom: clientChanges.notes.length ? 8 : 0 }}>{clientChanges.general}</div>}
                {clientChanges.notes.map((n) => {
                  const here = n.target && n.target.id === editing.id;
                  const done = doneNotes.has(editing.id + ':' + n.num);
                  return (
                    <div key={n.num} className="row" style={{ gap: 8, alignItems: 'flex-start', padding: '6px 0', borderTop: '1px solid var(--border)', opacity: done ? 0.5 : 1 }}>
                      <span style={{ flex: '0 0 20px', height: 20, borderRadius: 10, background: 'var(--accent)', color: '#fff', fontSize: 11, fontWeight: 700, display: 'grid', placeItems: 'center', marginTop: 1 }}>{n.num}</span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="mono" style={{ fontSize: 12, color: 'var(--text-3)', borderLeft: '3px solid #ffe08a', paddingLeft: 8 }}>{partLabelOf(n)}: <span style={{ background: '#ffe08a', color: '#14110f', padding: '0 2px', borderRadius: 2 }}>{n.quote}</span></div>
                        <div style={{ fontSize: 13, whiteSpace: 'pre-wrap', marginTop: 3, textDecoration: done ? 'line-through' : 'none' }}>{n.note}</div>
                      </div>
                      <div className="col" style={{ gap: 4, alignItems: 'flex-end' }}>
                        {here
                          ? <button className="btn sm" onClick={() => findNote(n)}>Find in script</button>
                          : n.target ? <button className="btn sm" onClick={() => gotoPart(n)}>Open that part →</button> : null}
                        <label className="mono" style={{ fontSize: 11, color: 'var(--text-4)', display: 'flex', gap: 4, alignItems: 'center', cursor: 'pointer' }}>
                          <input type="checkbox" checked={done} onChange={() => toggleNoteDone(editing.id + ':' + n.num)} /> done
                        </label>
                      </div>
                    </div>
                  );
                })}
                {noteMsg && <div className="mono" style={{ fontSize: 12, color: 'var(--accent)', marginTop: 6 }}>{noteMsg}</div>}
                {clientChanges.notes.some((n) => n.target && n.target.id === editing.id) && (
                  <details open style={{ marginTop: 8 }}>
                    <summary className="mono" style={{ fontSize: 11, color: 'var(--text-3)', cursor: 'pointer' }}>The client’s highlights in this part</summary>
                    <div className="mono" style={{ whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.7, maxHeight: 200, overflow: 'auto', marginTop: 6, color: 'var(--text-2)' }}>
                      <HighlightedText text={editBody}
                        ranges={clientChanges.notes.filter((n) => n.target && n.target.id === editing.id).map((n) => { const r = locateQuote(editBody, n.quote); return r ? [r[0], r[1], n.num] : null; }).filter(Boolean)} />
                    </div>
                  </details>
                )}
              </div>
            )}
            {noteHistory.length > 0 && (
              <details style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', padding: '8px 12px' }}>
                <summary className="mono" style={{ fontSize: 12, color: 'var(--text-3)', cursor: 'pointer' }}>Client note history ({noteHistory.length}) — never deleted, even after a resend</summary>
                {noteHistory.map((h) => (
                  <div key={h.id} style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-4)' }}>{fmtStamp(h.created_at)}{h.by_name ? ' · ' + h.by_name : ''}{h.decision ? ' · ' + String(h.decision).replace(/_/g, ' ') : ''}</div>
                    <div className="mono" style={{ fontSize: 12, color: 'var(--text-2)', whiteSpace: 'pre-wrap', marginTop: 2 }}>{h.comment}</div>
                  </div>
                ))}
              </details>
            )}
            <NotesThread clientId={clientId} scriptId={editing.id} collapsible />
            <textarea ref={editBodyRef} value={editBody} onChange={(e) => setEditBody(e.target.value)}
              style={{ flex: 1, minHeight: 340, resize: 'vertical', padding: 14, borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', font: 'inherit', fontSize: 15, lineHeight: 1.6 }} />
            <ExpressionTags value={editBody} onChange={setEditBody} textareaRef={editBodyRef} />
            <div className="mono" style={{ color: 'var(--text-4)', fontSize: 12 }}>
              {charCount(editBody).toLocaleString()} characters · ~{readTime(editBody)} read
            </div>
            <div className="row" style={{ gap: 8 }}>
              <input className="textarea" value={revisePrompt} onChange={(e) => setRevisePrompt(e.target.value)}
                placeholder={`Tell ${provider === 'openai' ? 'ChatGPT' : 'Claude'} how to revise this (e.g. “make it shorter and punchier”)…`}
                onKeyDown={(e) => { if (e.key === 'Enter' && !revising) reviseWithClaude(); }}
                style={{ minHeight: 0, height: 40, fontSize: 14, flex: 1 }} />
              <button className="btn sm" onClick={reviseWithClaude} disabled={revising || !revisePrompt.trim()}
                style={{ opacity: (revising || !revisePrompt.trim()) ? 0.5 : 1, whiteSpace: 'nowrap' }}>
                <Icon name="sparkle" size={13} /> {revising ? 'Revising…' : `Edit with ${provider === 'openai' ? 'ChatGPT' : 'Claude'}`}
              </button>
            </div>
            {err && <div className="mono" style={{ color: 'var(--accent)', fontSize: 12 }}>{err}</div>}
            {reviseNote && !err && <div className="mono" style={{ color: 'var(--ok)', fontSize: 12 }}>{reviseNote}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 10 }}>
              <button className="btn sm" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn primary sm" onClick={saveEdit}><Icon name="check" size={13} /> Save</button>
            </div>
          </div>
        </div>
      )}

      <ApprovalMethodModal open={!!askApprove} onClose={() => setAskApprove(null)} onConfirm={async (x) => { const a = askApprove; setAskApprove(null); await setApproval(a.sid, 'approved', a.status, x); }} />
      <SendReviewModal
        open={!!recordFor}
        title={recordFor ? (recordFor.title || recordFor.topic || '') : ''}
        heading="Send to client to record"
        hint="The client gets an email with a link to their portal's Record section. They need a portal login."
        sendLabel="Send email"
        busy={sendingRecord}
        onSend={doSendRecord}
        onClose={() => setRecordFor(null)}
      />
      <SendReviewModal
        open={!!sendScript}
        title={sendScript ? (sendScript.topic || sendScript.channel || '') : ''}
        busy={sendingApproval}
        onSend={doSendApproval}
        onClose={() => setSendScript(null)}
      />

      {/* Batch-cast options modal: one set of format options applied to every
          selected script, then a client-side queue submits the renders. */}
      {swapOpen && (
        <div onClick={() => { if (!swapBusy) setSwapOpen(false); }} style={{ position: 'fixed', inset: 0, background: 'rgba(20,17,15,0.55)', display: 'grid', placeItems: 'center', padding: 24, zIndex: 100 }}>
          <div onClick={(e) => e.stopPropagation()} className="card card-pad" style={{ width: 'min(520px, 96vw)', maxHeight: '90vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="label">Swap episodes</div>
            <div className="row" style={{ gap: 10, alignItems: 'center' }}>
              <select className="input" value={swapA} onChange={(e) => setSwapA(e.target.value)} style={{ flex: 1 }}>
                <option value="">Episode…</option>
                {swapChoices.map((n) => <option key={n} value={n} disabled={n === swapB}>E{n}</option>)}
              </select>
              <span aria-hidden="true">⇄</span>
              <select className="input" value={swapB} onChange={(e) => setSwapB(e.target.value)} style={{ flex: 1 }}>
                <option value="">Episode…</option>
                {swapChoices.map((n) => <option key={n} value={n} disabled={n === swapA}>E{n}</option>)}
              </select>
            </div>
            {swapPreview && [swapPreview.a, swapPreview.b].map((p, i) => {
              const other = i === 0 ? swapPreview.b : swapPreview.a;
              return (
                <div key={p.number} style={{ fontSize: 13 }}>
                  <strong>E{p.number} becomes E{other.number}</strong>{p.topic ? `: ${p.topic}` : ''}
                  <div className="mono" style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>
                    {p.scripts} scripts · {p.pieces} stitcher pieces · {p.casts} casts · {p.planner} planner rows · {p.images} images
                  </div>
                </div>
              );
            })}
            {swapPreview && !swapPreview.blockers.length && (
              <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>
                Scripts, videos, images, approvals and job numbers stay with their content and take the new number. Air dates stay with the episode number. Check any thumbnails with the number printed on them.
              </div>
            )}
            {swapPreview && swapPreview.blockers.map((b) => <div key={b} className="mono" style={{ color: 'var(--err)', fontSize: 12 }}>{b}</div>)}
            <label className="col" style={{ gap: 4 }}>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-4)' }}>Reason for the swap (required)</span>
              <textarea className="input" rows={2} value={swapReason} onChange={(e) => setSwapReason(e.target.value)} maxLength={300}
                placeholder="e.g. Client asked to run the holiday episode first" style={{ ...inputStyle, resize: 'vertical' }} />
            </label>
            {swapErr && <div className="mono" style={{ color: 'var(--err)', fontSize: 12 }}>{swapErr}</div>}
            <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn sm" disabled={swapBusy} onClick={() => setSwapOpen(false)}>Cancel</button>
              <button className="btn primary sm" disabled={swapBusy || !swapPreview || swapPreview.blockers.length > 0 || !swapReason.trim()} title={!swapReason.trim() ? 'Add the reason first' : undefined} style={!swapReason.trim() ? { opacity: 0.5 } : undefined} onClick={runSwap}>{swapBusy ? 'Swapping…' : 'Swap'}</button>
            </div>
          </div>
        </div>
      )}
      {holdOpen && (
        <div onClick={() => { if (!holdBusy) setHoldOpen(false); }} style={{ position: 'fixed', inset: 0, background: 'rgba(20,17,15,0.55)', display: 'grid', placeItems: 'center', padding: 24, zIndex: 100 }}>
          <div onClick={(e) => e.stopPropagation()} className="card card-pad" style={{ width: 'min(520px, 96vw)', maxHeight: '90vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="label">Put an episode on hold</div>
            <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <select className="input" value={holdEp} onChange={(e) => setHoldEp(e.target.value)} style={{ flex: 1, minWidth: 140 }}>
                <option value="">Episode…</option>
                {swapChoices.map((n) => <option key={n} value={n}>E{n}</option>)}
              </select>
              <label style={{ fontSize: 12.5, color: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 6 }}>
                Bring back on
                <input type="date" className="input" value={holdUntil} onChange={(e) => setHoldUntil(e.target.value)} style={{ ...inputStyle, padding: '6px 8px' }} />
              </label>
            </div>
            {holdPreview && (
              <div style={{ fontSize: 13 }}>
                <strong>E{holdPreview.ep}{holdPreview.topic ? `: ${holdPreview.topic}` : ''}</strong> leaves the queue ({holdPreview.scripts} scripts).
                {holdPreview.shifts.length > 0 && (
                  <div className="mono" style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 6, lineHeight: 1.6 }}>
                    {holdPreview.shifts.map((x) => <div key={x.from}>E{x.from} becomes E{x.to}{x.topic ? `: ${x.topic}` : ''}</div>)}
                  </div>
                )}
              </div>
            )}
            {holdPreview && !holdPreview.blockers.length && (
              <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>
                Its scripts, approvals, casts and images stay together, just without a number. {holdUntil ? `On ${fmtAir(holdUntil)} it comes back` : 'When you resume it, it comes back'} as the next episode at the end of the queue. Check any thumbnails with the number printed on them.
              </div>
            )}
            {holdPreview && (holdPreview.warnings || []).map((w) => <div key={w} className="mono" style={{ color: 'var(--warn)', fontSize: 12 }}>{w}</div>)}
            {holdPreview && holdPreview.blockers.map((b) => <div key={b} className="mono" style={{ color: 'var(--err)', fontSize: 12 }}>{b}</div>)}
            <label className="col" style={{ gap: 4 }}>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-4)' }}>Reason for the hold (required)</span>
              <textarea className="input" rows={2} value={holdReason} onChange={(e) => setHoldReason(e.target.value)} maxLength={500}
                placeholder="e.g. Waiting on the client's new pricing" style={{ ...inputStyle, resize: 'vertical' }} />
            </label>
            {holdErr && <div className="mono" style={{ color: 'var(--err)', fontSize: 12 }}>{holdErr}</div>}
            <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn sm" disabled={holdBusy} onClick={() => setHoldOpen(false)}>Cancel</button>
              <button className="btn primary sm" disabled={holdBusy || !holdPreview || holdPreview.blockers.length > 0 || !holdReason.trim()} title={!holdReason.trim() ? 'Add the reason first' : undefined} style={!holdReason.trim() ? { opacity: 0.5 } : undefined} onClick={runHold}>{holdBusy ? 'Holding…' : 'Put on hold'}</button>
            </div>
          </div>
        </div>
      )}
      {castOpen && (
        <div onClick={() => { if (!batchBusy) setCastOpen(false); }} style={{ position: 'fixed', inset: 0, background: 'rgba(20,17,15,0.55)', display: 'grid', placeItems: 'center', padding: 24, zIndex: 200 }}>
          <div onClick={(e) => e.stopPropagation()} className="card card-pad" style={{ width: 'min(520px, 96vw)', maxHeight: '90vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="label">Cast {selected.size} script{selected.size === 1 ? '' : 's'} — format options</div>

            <label className="col" style={{ gap: 4 }}>
              <span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>Avatar</span>
              {castLoadingAv ? (
                <span className="mono" style={{ color: 'var(--text-4)', fontSize: 12 }}>Loading avatars…</span>
              ) : castAvatars.length ? (
                <select value={castAvatarId || ''} onChange={(e) => setCastAvatarId(Number(e.target.value) || e.target.value)} style={inputStyle}>
                  {castAvatars.filter((a) => !a._talent).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  {castAvatars.some((a) => a._talent) && (
                    <optgroup label="Talent library (generic AI talent)">
                      {castAvatars.filter((a) => a._talent).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </optgroup>
                  )}
                </select>
              ) : (
                <span className="mono" style={{ color: 'var(--accent)', fontSize: 12 }}>No ready avatar for this client and no talent in the Talent library — build a twin in Studio or add talent first.</span>
              )}
            </label>

            {/* Render engine, expressiveness and delivery — same choices as Studio's single cast. */}
            {(() => {
              const pill = (on, disabled) => ({ flex: 1, justifyContent: 'center', opacity: disabled ? 0.4 : 1,
                background: on ? 'var(--surface-2)' : 'transparent', borderColor: on ? 'var(--accent)' : 'var(--border)', color: on ? 'var(--text)' : 'var(--text-2)' });
              const noExpr = castEngine === 'avatar_v' || castEngine === 'avatar_iii' || castIsHedra;
              const noDelivery = castEngine === 'avatar_iii';
              return (
                <div className="col" style={{ gap: 10 }}>
                  <div className="col" style={{ gap: 4 }}>
                    <span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>Render engine</span>
                    <div className="row" style={{ gap: 4 }}>
                      {[{ k: 'auto', t: 'Auto' }, { k: 'avatar_v', t: 'Avatar V' }, { k: 'avatar_iv', t: 'Avatar IV' }, { k: 'avatar_iii', t: 'Avatar III' }].map((o) => (
                        <button key={o.k} className="btn sm" style={pill(castEngine === o.k)}
                          onClick={() => { setCastEngine(o.k); if (o.k === 'avatar_v' && castAspect === '1:1') setCastAspect('auto'); }}>{o.t}</button>
                      ))}
                      {castHedra.enabled && castHedra.models.length > 0 && (
                        <button className="btn sm" style={pill(castIsHedra)}
                          onClick={() => { if (!castIsHedra) setCastEngine('hedra:' + castHedra.models[0].id); }}>Hedra</button>
                      )}
                    </div>
                    {castIsHedra && (
                      <div className="col" style={{ gap: 4 }}>
                        <select value={castEngine.slice(6)} onChange={(e) => setCastEngine('hedra:' + e.target.value)} style={{ ...inputStyle, width: '100%', fontSize: 12 }}>
                          {HEDRA_GROUPS.map((g) => ({ ...g, list: castHedra.models.filter((m) => hedraKind(m) === g.kind) })).filter((g) => g.list.length).map((g) => (
                            <optgroup key={g.kind} label={g.label}>
                              {g.list.map((m) => <option key={m.id} value={m.id}>{m.label} - {m.note}</option>)}
                            </optgroup>
                          ))}
                        </select>
                        <div className="row" style={{ gap: 4 }}>
                          {castHedraResList.map((r) => (
                            <button key={r} className="btn sm" style={pill(castEffRes === r)} onClick={() => setCastHedraRes(r)}>{r}</button>
                          ))}
                        </div>
                      </div>
                    )}
                    <span className="mono" style={{ color: 'var(--text-4)', fontSize: 10, lineHeight: 1.5 }}>
                      {castIsHedra ? (hedraKind(castHedraModel) === 'reference'
                        ? `Hedra - ${HEDRA_GROUPS[1].hint} Longer scripts fail (${castHedraModel.note}). Sent with the Delivery text: "${castHedraOpt.default_direction || ''}"`
                        : `Hedra - animates the avatar's photo (cropped to each script's shape) with the same voice track. Expressiveness doesn't apply; the Delivery text is the only prompt Hedra gets.${castHedraModel && !castHedraModel.longform ? ` This model takes ${castHedraModel.note} - longer scripts will fail.` : ''}`)
                        : castEngine === 'avatar_v' ?'Avatar V - preserves the photo\u2019s teeth/structure; minimal expression. No 1:1.'
                        : castEngine === 'avatar_iv' ? 'Avatar IV - more expressive delivery, but photo twins can show the wide-smile glitch.'
                        : castEngine === 'avatar_iii' ? 'Avatar III - steadiest render: jewelry and accessories stay put. Ignores Expressiveness and Delivery.'
                        : 'Auto - Avatar V for photo twins (falls back to IV), Avatar IV for stock avatars.'}
                    </span>
                  </div>
                  <div className="col" style={{ gap: 4 }}>
                    <span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>Expressiveness</span>
                    <div className="row" style={{ gap: 4 }}>
                      {['low', 'medium', 'high'].map((k) => (
                        <button key={k} className="btn sm" disabled={noExpr} style={pill(castExpr === k, noExpr)} onClick={() => setCastExpr(k)}>{k[0].toUpperCase() + k.slice(1)}</button>
                      ))}
                    </div>
                    {noExpr && <span className="mono" style={{ color: 'var(--text-4)', fontSize: 10 }}>{castIsHedra ? 'Hedra has no expressiveness setting.' : castEngine === 'avatar_v' ?'Avatar V ignores expressiveness — use Delivery below, or switch to Avatar IV.' : 'Avatar III ignores expressiveness.'}</span>}
                  </div>
                  <div className="col" style={{ gap: 4 }}>
                    <span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>Delivery</span>
                    <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                      {['calm', 'warm', 'energetic', 'laughing', 'serious'].map((d) => (
                        <button key={d} className="btn sm" disabled={noDelivery} style={{ ...pill(!castCustom.trim() && castDelivery === d, noDelivery), flex: 'none' }}
                          onClick={() => { setCastDelivery(d); setCastCustom(''); }}>{d[0].toUpperCase() + d.slice(1)}</button>
                      ))}
                    </div>
                    <input value={castCustom} onChange={(e) => setCastCustom(e.target.value)} disabled={noDelivery}
                      placeholder="Custom expression, overrides the preset - e.g. laughs, then leans in warmly"
                      style={{ ...inputStyle, width: '100%', fontSize: 12, opacity: noDelivery ? 0.5 : 1 }} />
                    {!noDelivery && (
                      <PromptLibrary token={(castAvatars.find((a) => a.id === castAvatarId) || {})._token} engineKind={castIsHedra ? 'hedra' : 'heygen'}
                        value={castCustom} onPick={(t) => setCastCustom(t)} selStyle={inputStyle} />
                    )}
                    <span className="mono" style={{ color: 'var(--text-4)', fontSize: 10, lineHeight: 1.5 }}>
                      {noDelivery ? 'Avatar III ignores Delivery - it renders a steady, neutral read. ' : ''}Applies to every script in this batch. Drives gestures + expression on Avatar IV and V.
                    </span>
                  </div>
                </div>
              );
            })()}

            {(() => {
              const av = castAvatars.find((a) => a.id === castAvatarId);
              if (!av || !av.heygen_group_id) return null;
              if (av._talent) {
                return (
                  <span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>
                    Talent library avatar · voice {av.voice_name || 'set in Talent'} · change its look or voice on the Talent page.
                  </span>
                );
              }
              return (
                <div className="col" style={{ gap: 4 }}>
                  <span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>Look</span>
                  <LookPicker key={av.id} avatar={av}
                    onSet={(lookId) => setCastAvatars((xs) => xs.map((x) => (x.id === av.id ? { ...x, heygen_avatar_id: lookId } : x)))} />
                  <span className="mono" style={{ color: 'var(--text-4)', fontSize: 10 }}>
                    Used for every script in this batch. Picking one also sets it as {av.name}'s active look, same as in Studio.
                  </span>
                </div>
              );
            })()}

            <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
              <label className="col" style={{ gap: 4 }}>
                <span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>Aspect</span>
                <div className="row" style={{ gap: 6 }}>
                  {['auto', '16:9', '9:16', '1:1'].map((a) => (
                    <button key={a} className={'btn sm' + (castAspect === a ? ' primary' : '')} onClick={() => setCastAspect(a)}
                      disabled={a === '1:1' && castEngine === 'avatar_v'} title={a === '1:1' && castEngine === 'avatar_v' ? 'Avatar V has no 1:1' : undefined} style={a === '1:1' && castEngine === 'avatar_v' ? { opacity: 0.4 } : undefined}>{a === 'auto' ? 'Auto' : a}</button>
                  ))}
                </div>
                <span className="mono" style={{ color: 'var(--text-4)', fontSize: 10 }}>Shortforms always cast 9:16.{castAspect === 'auto' ? ' Others → 16:9.' : ` Others → ${castAspect}.`}</span>
              </label>
            </div>

{castProgress && (
              <div className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>
                {batchBusy ? `Casting ${castProgress.done + 1} of ${castProgress.total}…` : `Queued ${castProgress.done} of ${castProgress.total}.`}
                {castProgress.failed.length > 0 && (
                  <div style={{ color: 'var(--accent)', marginTop: 6 }}>
                    {castProgress.failed.length} failed:
                    {castProgress.failed.map((f, i) => <div key={i} style={{ fontSize: 11 }}>• {f.title} — {f.error}</div>)}
                  </div>
                )}
              </div>
            )}

            <div className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>Casting spends render credits. Keep this tab open until all are queued (a few seconds each) — the renders then finish on their own.</div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn sm" onClick={() => setCastOpen(false)} disabled={batchBusy}>{castProgress && !batchBusy ? 'Close' : 'Cancel'}</button>
              <button className="btn primary sm" onClick={runCast} disabled={batchBusy || castLoadingAv || !castAvatars.length}>
                <Icon name="sparkle" size={12} /> {batchBusy ? 'Casting…' : `Cast ${selected.size}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const Field = ({ label, value, link }) => (
  <div>
    <div className="mono" style={{ color: 'var(--text-3)', fontSize: 12, marginBottom: 3 }}>{label}</div>
    <div style={{ fontSize: 13, lineHeight: 1.5, color: value ? 'var(--text)' : 'var(--text-4)', whiteSpace: 'pre-line', wordBreak: 'break-word' }}>
      {value
        ? (link ? <a href={/^https?:\/\//.test(value) ? value : `https://${value}`} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)' }}>{value}</a> : value)
        : '— not on file'}
    </div>
  </div>
);

const ResultCard = ({ script, label, onCopy, onDownload, onEdit, onSend, onCast, onDelete }) => {
  const checks = script.checks || { issues: [] };
  const parts = script.channel === 'longform' ? splitParts(script.body) : [script.body];
  const clean = !checks.issues || checks.issues.length === 0;
  return (
    <div className="card card-pad" style={chStripe(script.channel)}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <span className="badge" style={chBadgeStyle(script.channel)}>{label}</span>
        {script.job_number && <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)', border: '1px solid var(--border)', borderRadius: 4, padding: '1px 5px', marginRight: 'auto', marginLeft: 8 }}>Job {script.job_number}</span>}
        {clean
          ? <span className="mono" style={{ color: 'var(--ok)' }}>✓ verified</span>
          : <span className="mono" style={{ color: 'var(--gold, #b8852a)' }}>⚠ review</span>}
      </div>
      <div style={{ fontFamily: 'var(--f-display)', fontSize: 19, lineHeight: 1.25, marginBottom: 6 }}>
        <span className="mono" style={{ fontSize: 12, color: 'var(--text-4)' }}>{epPrefix(script)}{typePrefix(script.channel, script.variant)}: </span>
        {(script.title && script.title.trim()) || (script.topic && script.topic.trim()) || 'Untitled'}
      </div>
      {Array.isArray(script.keywords) && script.keywords.length > 0 && (
        <div className="row" style={{ gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
          {script.keywords.map((k) => <span key={k} className="badge">{k}</span>)}
        </div>
      )}
      {script.description && (
        <div className="mono" style={{ fontSize: 12, lineHeight: 1.6, color: 'var(--text-3)', marginBottom: 10, paddingBottom: 10, borderBottom: '1px solid var(--border)' }}>
          {script.description}
          <span style={{ color: 'var(--text-4)' }}> · {script.description.length}/500</span>
        </div>
      )}
      {script.hashtags && SOCIAL_CHANNELS.has(script.channel) && (
        <div className="mono" style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--accent)', marginBottom: 10 }}>{Array.isArray(script.hashtags) ? script.hashtags.join(' ') : script.hashtags}</div>
      )}
      <div style={{ fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap', color: 'var(--text)' }}>{script.body}</div>
      {!clean && (
        <div className="mono" style={{ marginTop: 10, color: 'var(--gold, #b8852a)' }}>
          {checks.issues.join(' · ')}
        </div>
      )}
      <div className="row" style={{ marginTop: 12, gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <button className="btn sm" onClick={() => printScript(script, label)}><Icon name="doc" size={12} /> Print</button>
        <span className="mono" style={{ color: 'var(--text-4)', fontSize: 12, marginRight: 4 }}>
          {parts.length > 1
            ? parts.map((p, i) => `Part ${i + 1}: ${charCount(p).toLocaleString()} chars · ~${readTime(p)}`).join('  |  ')
            : <>{charCount(script.body).toLocaleString()} chars · ~{readTime(script.body)} read</>}
        </span>
        <button className="btn sm" onClick={onCopy}><Icon name="doc" size={12} /> Copy</button>
        {onDownload && <button className="btn sm" onClick={onDownload}><Icon name="download" size={12} /> Download</button>}
        {onEdit && <button className="btn sm" onClick={onEdit}><Icon name="sliders" size={12} /> Edit</button>}
        {onSend && <button className="btn sm" onClick={onSend}><Icon name="send" size={12} /> Send for approval</button>}
        {isUgc(script) && <span className="mono" style={{ fontSize: 11, color: 'var(--gold-2)' }}>{productionLabel(script)}</span>}
        {onCast && (parts.length > 1
          ? parts.map((p, i) => <button key={i} className="btn sm" onClick={() => onCast(p, i + 1)}><Icon name="sparkle" size={12} /> Cast part {i + 1}</button>)
          : <button className="btn sm" onClick={() => onCast(script.body, null)}><Icon name="sparkle" size={12} /> Cast</button>)}
        {onDelete && <button className="btn sm" onClick={onDelete} style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}><Icon name="close" size={12} /> Delete</button>}
      </div>
    </div>
  );
};

export { ScriptsView };

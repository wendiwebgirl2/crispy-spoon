import React, { useState, useEffect } from 'react'
import { fmtStamp, Icon, downloadWithPrompt, buildArchiveZip, SendReviewModal, ApprovalMethodModal, approvalMethodLabel } from './shared.jsx'
import { ep, video, rec, clientToken, sched } from './dashboard-api.js'
import { api, episodeWaveformStart, episodeWaveformStatus, episodeWaveformFileUrl } from './api.js'
import { LookPicker } from './brief.jsx'
import { NotesThread } from './notes-thread.jsx'
import { StaticPostEditor } from './static-post.jsx'

const inputStyle = {
  background: 'var(--surface-2)', color: 'var(--text)',
  border: '1px solid var(--border)', borderRadius: 'var(--r-sm)',
  fontFamily: 'var(--f-mono)', fontSize: 13, padding: '9px 11px',
  boxSizing: 'border-box', width: '100%',
};

// Render a stored 24h "HH:MM" air time as regular 12-hour time (e.g. "2:30 PM").
const fmtAirTime = (t) => {
  const m = String(t || '').match(/^(\d{1,2}):(\d{2})/); if (!m) return '';
  let h = +m[1]; const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return `${h}:${m[2]} ${ap}`;
};
// "Aired Jun 3, 2026 · 2:30 PM" from air_date/air_time (either may be blank).
const fmtAired = (d, t) => {
  const parts = [];
  if (d) { const dt = new Date(d + 'T00:00:00'); parts.push(isNaN(dt) ? d : dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })); }
  if (t) parts.push(fmtAirTime(t));
  return parts.join(' · ');
};
// Render a SQL datetime('now') string (UTC, no zone marker) as regular
// 12-hour local time, e.g. "Sep 15, 8:26 PM" — for stitched_at and similar.
const fmtWhen = (s) => {
  if (!s) return '';
  const iso = String(s).includes('T') ? String(s) : String(s).replace(' ', 'T');
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + 'Z');
  if (isNaN(d.getTime())) return String(s);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};

// Duplicated from scripts.jsx / client-detail.jsx (no shared module between
// these views) — change one, change all three.
const typePrefix = (channel, variant) => {
  if (channel === 'shortform') return 'SF' + (variant || 1);
  if (channel === 'longform') return 'LF';
  if (channel === 'tvradio') return 'TV' + (variant || 1);
  if (channel === 'blog') return 'Blog';
  if (channel === 'static') return 'Post';
  return (channel || '—').slice(0, 2).toUpperCase();
};

// Episode title for a script: "E{n} - {LF/SF#}: {title}" — the episode number
// sits BEFORE the LF/SF tag, then the original title (matches castTitleFor).
const scriptEpLabel = (s) => {
  const n = String(s.episode_number || '').trim().replace(/^E/i, '');
  const t = (s.title && s.title.trim()) || (s.topic && s.topic.trim()) || ('Script ' + s.id);
  return `${n ? `E${n} - ` : ''}${typePrefix(s.channel, s.variant)}: ${t}`;
};

// The piece kind (Longform / Shortform / TV·Radio / Blog) is encoded in the
// episode title prefix "E{n} - {TAG}{variant}: {subject}" set by scriptEpLabel.
// Parse it back out for grouping + labeling in the right rail.
const pieceKind = (e) => {
  const m = String((e && e.title) || '').match(/^E\d+\s*[-–]\s*([A-Za-z]+)(\d*)\s*:/);
  const tag = m ? m[1].toUpperCase() : '';
  const variant = m && m[2] ? +m[2] : 0;
  if (tag === 'LF') return { label: 'Longform', order: 0, variant };
  if (tag === 'SF') return { label: 'Shortform' + (variant ? ' ' + variant : ''), order: 1, variant };
  if (tag === 'TV') return { label: 'TV / Radio' + (variant ? ' ' + variant : ''), order: 2, variant };
  if (tag === 'BLOG') return { label: 'Blog', order: 3, variant };
  return { label: '', order: 9, variant };
};

// The subject line without the "E{n} - {TAG}: " prefix, for compact display.
const baseSubject = (e) => {
  const t = String((e && e.title) || '').trim();
  const m = t.match(/^E\d+\s*[-–]\s*[A-Za-z]+\d*\s*:\s*(.+)$/);
  if (m) return m[1].trim();
  const m2 = t.match(/^E\d+\s*[-–]\s*(.+)$/);
  return (m2 ? m2[1] : t).trim() || 'Untitled episode';
};

// Trim a music slot (generated intros are ~20s — keep a quick sting) and save it
// to the client's Assets as 'music' so "Client asset…" can reuse it on any episode.
// Trims always cut from the slot's original, so they can be redone longer or shorter.
function AudioTrimBar({ cid, epId, slot, onChanged }) {
  const [start, setStart] = useState(0);
  const [length, setLength] = useState(6);
  const [fade, setFade] = useState(true);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const trim = async () => {
    setBusy('trim'); setMsg('');
    try {
      const r = await ep.trimAudio(cid, epId, { slot, start: Number(start) || 0, length: Number(length), fadeOut: fade });
      setMsg(`Trimmed to ${r.length}s${r.fullLength ? ` (from ${r.fullLength}s — trim again any time to change it)` : ''}.`);
      if (onChanged) await onChanged();
    } catch (e) { setMsg(e.message); } finally { setBusy(''); }
  };
  const save = async () => {
    const name = window.prompt('Name this in the client\'s music library:', slot === 'outro_music' ? 'Outro music' : 'Intro music');
    if (name == null) return;
    setBusy('save'); setMsg('');
    try {
      const r = await ep.saveAudioAsset(cid, epId, slot, name);
      setMsg(`Saved to the music library as "${r.filename}" — pick it from "Client asset…" on any episode.`);
      if (onChanged) await onChanged();
    } catch (e) { setMsg(e.message); } finally { setBusy(''); }
  };
  const num = { ...inputStyle, width: 64, padding: '4px 6px' };
  return (
    <div style={{ marginTop: 8 }}>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>Trim: start</span>
        <input type="number" min="0" step="0.5" value={start} onChange={(e) => setStart(e.target.value)} style={num} />
        <span className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>keep</span>
        <input type="number" min="1" step="0.5" value={length} onChange={(e) => setLength(e.target.value)} style={num} />
        <span className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>seconds</span>
        <label className="row" style={{ gap: 4, alignItems: 'center', fontSize: 12 }}>
          <input type="checkbox" checked={fade} onChange={(e) => setFade(e.target.checked)} /> fade out
        </label>
        <button className="btn sm" onClick={trim} disabled={!!busy || !(Number(length) > 0)}>{busy === 'trim' ? 'Trimming…' : 'Trim'}</button>
        <button className="btn sm" onClick={save} disabled={!!busy} title="Save this audio to the client's Assets (music) to reuse it on other episodes.">
          <Icon name="download" size={12} /> {busy === 'save' ? 'Saving…' : 'Save to library'}
        </button>
      </div>
      {msg && <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 4 }}>{msg}</div>}
    </div>
  );
}

function SlotCard({ name, label, pathField, full, busy, audioOpts, recordings = [], avatarVideos = [], assets = [], onUseAsset, onStillSec, onUpload, onSynth, onUseRecording, onUseVideo, onClearVideo, onClearSlot }) {
  const [recPick, setRecPick] = useState('');
  const [vidPick, setVidPick] = useState('');
  const videoField = name + '_video_path';
  const isVideo = !!full[videoField];
  const stillField = name + '_still_path';
  const hasStill = !!full[stillField];
  const [stillSecs, setStillSecs] = useState(full[name + '_still_sec'] || 5);
  const set = isVideo || full[pathField] || hasStill;
  const kindLabel = isVideo ? 'video' : (full[pathField] ? (hasStill ? 'audio + image' : 'audio') : (hasStill ? 'image' : 'empty'));
  const sourceLabel = (full.slot_labels && (() => { try { return JSON.parse(full.slot_labels)[name]; } catch { return null; } })()) || null;
  return (
    <div className="card card-pad" style={{ marginBottom: 10 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontWeight: 600, fontSize: 13 }}>{label}</div>
        <div className="row" style={{ gap: 6, alignItems: 'center' }}>
          {set && <button className="btn sm" onClick={() => onClearSlot(name)}>Clear</button>}
          <span className="badge" title={sourceLabel || ''} style={{ color: set ? 'var(--ok)' : 'var(--text-4)', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {kindLabel}{set && sourceLabel ? ' · ' + sourceLabel : ''}
          </span>
        </div>
      </div>
      <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <input type="file" onChange={(e) => onUpload(name, e.target.files[0])} title="Upload any file — audio, image, or video" style={{ fontSize: 12, maxWidth: 220 }} />
        {onUseAsset && assets.length > 0 && (
          <select value="" onChange={(e) => { if (e.target.value) onUseAsset(Number(e.target.value), name); }} style={{ ...inputStyle, width: 220 }}>
            <option value="">Client asset…</option>
            {assets.map((a) => <option key={a.id} value={a.id}>{(a.kind ? a.kind + ' · ' : '') + (a.filename || ('asset ' + a.id))}</option>)}
          </select>
        )}
        {hasStill && !isVideo && !full[pathField] && onStillSec && (
          <label className="mono" style={{ fontSize: 12, display: 'flex', gap: 5, alignItems: 'center' }}>
            hold
            <input type="number" min="1" max="600" value={stillSecs}
              onChange={(e) => setStillSecs(e.target.value)}
              onBlur={() => onStillSec(name, Number(stillSecs) || 5)}
              style={{ ...inputStyle, width: 64 }} />
            sec
          </label>
        )}
        {audioOpts.length > 0 && (
          <>
            <span className="mono" style={{ color: 'var(--text-4)' }}>or synth:</span>
            <select defaultValue="" onChange={(e) => onSynth(name, e.target.value)} style={{ ...inputStyle, width: 200 }}>
              <option value="">—</option>
              {audioOpts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          </>
        )}
        {busy === name && <span className="mono" style={{ color: 'var(--text-3)' }}>working…</span>}
      </div>
      {recordings.length > 0 && (
        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          <span className="mono" style={{ color: 'var(--text-4)' }}>or client recording:</span>
          <select value={recPick} onChange={(e) => setRecPick(e.target.value)} style={{ ...inputStyle, width: 240 }}>
            <option value="">—</option>
            {recordings.map((r) => <option key={r.id} value={r.id}>take {String(r.id).slice(0, 8)} · {Math.round((r.bytes || 0) / 1024)}KB</option>)}
          </select>
          <button className="btn sm" onClick={() => { if (recPick) onUseRecording(name, recPick); }}>Use recording</button>
        </div>
      )}
      {avatarVideos.length > 0 && (
        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          <span className="mono" style={{ color: 'var(--text-4)' }}>or avatar video:</span>
          <select value={vidPick} onChange={(e) => setVidPick(e.target.value)} style={{ ...inputStyle, width: 240 }}>
            <option value="">—</option>
            {avatarVideos.map((v) => <option key={v.id} value={v.url}>{(v.title || v.script || 'video').slice(0, 50)}</option>)}
          </select>
          <button className="btn sm" onClick={() => { if (vidPick) { const v = avatarVideos.find((x) => x.url === vidPick); onUseVideo(name, vidPick, (v && (v.title || v.script) || '').slice(0, 60)); } }}>Use video</button>
          {isVideo && <button className="btn sm" onClick={() => onClearVideo(name)}>Clear video</button>}
        </div>
      )}
    </div>
  );
}

// B-roll cutaways over a main recording part (body/body2/body3) — for each
// [start, start+duration) the stitcher cuts the picture to a montage (any
// video-kind client asset, e.g. a rendered montage) full-frame while that
// part's own audio keeps playing, then cuts back. Any number can be added
// to a single part — they're applied in start-time order at stitch time.
// Only shown once that part actually holds a video — a cutaway makes no
// sense over an audio-only or image-card part.
const PART_LABEL = { body: 'Part 1', body2: 'Part 2', body3: 'Part 3' };
function CutawayCard({ part, videoPathField, full, assets = [], busy, onAdd, onRemove }) {
  const videoAssets = assets.filter((a) => a.kind === 'video' || /\.(mp4|mov|m4v|webm)$/i.test(a.filename || ''));
  const [assetId, setAssetId] = useState('');
  const [start, setStart] = useState('');
  const list = (full.cutaways && full.cutaways[part]) || [];

  if (!full[videoPathField]) return null;

  const add = () => {
    onAdd(part, Number(assetId), Number(start));
    setAssetId(''); setStart('');
  };

  return (
    <div className="card card-pad" style={{ marginBottom: 10, marginTop: -4 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontWeight: 600, fontSize: 13 }}>Montage cutaways over {PART_LABEL[part]}</div>
      </div>
      <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-4)', marginTop: 4 }}>
        From each chosen point, the picture cuts full-frame to that montage for its own natural length (played once, never looped or stretched), then cuts back for the rest — while {PART_LABEL[part]}'s own audio keeps playing throughout. Seconds count from the start of {PART_LABEL[part]} itself, not the whole episode. Add as many as you like — they're applied in time order.
      </div>
      {list.length > 0 && (
        <div className="col" style={{ gap: 4, marginTop: 8 }}>
          {list.map((c) => (
            <div key={c.id} className="row" style={{ gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
              <span className="mono" style={{ fontSize: 12, color: 'var(--ok)' }}>
                {'✓'} {c.startSec}s{c.label ? ' — ' + c.label : ''}
              </span>
              <button className="btn sm" disabled={busy} onClick={() => onRemove(c.id)}>Remove</button>
            </div>
          ))}
        </div>
      )}
      {videoAssets.length === 0 ? (
        <div className="mono" style={{ fontSize: 12, color: 'var(--text-4)', marginTop: 8 }}>
          No montage or other video asset for this client yet — render one first (Studio → Montage).
        </div>
      ) : (
        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <select value={assetId} onChange={(e) => setAssetId(e.target.value)} style={{ ...inputStyle, width: 220 }}>
            <option value="">Montage / video asset…</option>
            {videoAssets.map((a) => <option key={a.id} value={a.id}>{a.filename || ('asset ' + a.id)}</option>)}
          </select>
          <label className="mono" style={{ fontSize: 12, display: 'flex', gap: 5, alignItems: 'center' }}>
            starts at
            <input type="number" min="0" value={start} onChange={(e) => setStart(e.target.value)} style={{ ...inputStyle, width: 64 }} />
            sec into {PART_LABEL[part]}
          </label>
          <button className="btn sm primary" disabled={busy || !assetId || start === ''} onClick={add}>
            Add cutaway
          </button>
        </div>
      )}
    </div>
  );
}

// Video overlays for the stitched episode: logo over the whole video, a
// lower-third once early in the main part, an opening title card, and a call to
// action built on the end card. Brand colors come from the Brief; logos from
// Assets (type "logo"). The parent keys this card on the episode, so the form
// starts fresh when another episode opens. Nothing applies until saved — an episode that was never
// set up stitches exactly as before.
const OV_CORNER_LABEL = { tr: 'Top right', tl: 'Top left', br: 'Bottom right', bl: 'Bottom left' };
function OverlaysCard({ cid, epId, full, onSaved }) {
  const start = full.overlays || full.overlay_defaults || {};
  const [o, setO] = useState(start);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const set = (part, k, v) => { setO((x) => ({ ...x, [part]: { ...(x[part] || {}), [k]: v } })); setDirty(true); setMsg(''); };
  const save = async (val) => {
    setBusy(true); setMsg('');
    try {
      const out = await ep.overlays(cid, epId, val);
      // Show what the server actually stored (it clamps/cleans values).
      setO((out && out.overlays) || full.overlay_defaults || {});
      setDirty(false); setMsg(val ? 'Saved — applied on the next stitch.' : 'Overlays turned off.');
      await onSaved();
    }
    catch (e) { setMsg('Could not save: ' + (e.message || e)); } finally { setBusy(false); }
  };
  const logos = full.overlay_logos || [];
  const colors = full.overlay_colors || {};
  const lg = o.logo || {}, lt = o.lower_third || {}, oc = o.open_card || {}, ec = o.end_cta || {};
  const isVideo = (full.output_format || 'video') === 'video';
  const toggle = (part, label) => (
    <label className="row" style={{ gap: 8, alignItems: 'center', cursor: 'pointer', fontWeight: 600, fontSize: 13 }}>
      <input type="checkbox" checked={!!(o[part] && o[part].on)} onChange={(e) => set(part, 'on', e.target.checked)} /> {label}
    </label>
  );
  const sub = { marginLeft: 24, marginTop: 8, gap: 8, flexWrap: 'wrap' };
  const note = { color: 'var(--text-4)', fontSize: 11, marginLeft: 24, marginTop: 4 };
  return (
    <div className="card card-pad" style={{ marginBottom: 10 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontWeight: 600, fontSize: 13 }}>Overlays <span className="mono" style={{ color: 'var(--text-4)' }}>(logo, lower-third, opening &amp; end cards — video only)</span></div>
        <span className="badge" style={{ color: full.overlays ? 'var(--ok)' : 'var(--text-4)' }}>{full.overlays ? 'set' : 'not set up'}</span>
      </div>
      {!isVideo && <div className="mono" style={{ color: 'var(--text-4)', fontSize: 11, marginTop: 6 }}>Overlays only apply when the output format is Video.</div>}
      <div className="row" style={{ gap: 8, alignItems: 'center', marginTop: 8, fontSize: 11 }}>
        <span className="mono" style={{ color: 'var(--text-4)' }}>Brand colors:</span>
        <span title="Primary" style={{ width: 16, height: 16, borderRadius: 4, background: colors.primary, border: '1px solid var(--border)' }} />
        <span title="Accent" style={{ width: 16, height: 16, borderRadius: 4, background: colors.accent, border: '1px solid var(--border)' }} />
        <span className="mono" style={{ color: 'var(--text-4)' }}>{colors.from_brief ? 'from the Brief' : 'cue:creative defaults — set Primary / Accent in the Brief'}</span>
      </div>

      <div style={{ marginTop: 12 }}>
        {toggle('logo', 'Logo — over the whole episode')}
        {logos.length ? (
          <div className="row" style={sub}>
            <select value={lg.asset_id || ''} onChange={(e) => set('logo', 'asset_id', Number(e.target.value) || null)} style={{ ...inputStyle, width: 220 }}>
              <option value="">Pick a logo…</option>
              {logos.map((a) => <option key={a.id} value={a.id}>{a.filename || ('logo ' + a.id)}</option>)}
            </select>
            <select value={lg.corner || 'tr'} onChange={(e) => set('logo', 'corner', e.target.value)} style={{ ...inputStyle, width: 140 }}>
              {Object.entries(OV_CORNER_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <select value={lg.size || 'm'} onChange={(e) => set('logo', 'size', e.target.value)} style={{ ...inputStyle, width: 110 }}>
              <option value="s">Small</option><option value="m">Medium</option><option value="l">Large</option>
            </select>
          </div>
        ) : <div className="mono" style={note}>No logo yet — upload one in Studio → Assets with type “logo” (PNG with a transparent background looks best).</div>}
      </div>

      <div style={{ marginTop: 14 }}>
        {toggle('lower_third', 'Lower-third — once, near the start of the main part')}
        <div className="row" style={sub}>
          <input value={lt.name || ''} onChange={(e) => set('lower_third', 'name', e.target.value)} maxLength={80} placeholder="Name" style={{ ...inputStyle, width: 220 }} />
          <input value={lt.title || ''} onChange={(e) => set('lower_third', 'title', e.target.value)} maxLength={120} placeholder="Title line (optional)" style={{ ...inputStyle, flex: 1, minWidth: 200 }} />
        </div>
        <div className="mono" style={note}>Shows ~1s in, for 5s. Sits along the bottom, on the side away from the logo, so they never overlap.</div>
      </div>

      <div style={{ marginTop: 14 }}>
        {toggle('open_card', 'Opening card — title card before the intro')}
        <div className="row" style={sub}>
          <input value={oc.title || ''} onChange={(e) => set('open_card', 'title', e.target.value)} maxLength={160} placeholder="Title" style={{ ...inputStyle, flex: 1, minWidth: 220 }} />
          <input value={oc.subtitle || ''} onChange={(e) => set('open_card', 'subtitle', e.target.value)} maxLength={120} placeholder="Subtitle (optional)" style={{ ...inputStyle, width: 200 }} />
          <label className="row mono" style={{ gap: 6, alignItems: 'center', fontSize: 12 }}>
            <input type="number" min={1} max={15} value={oc.sec || 3} onChange={(e) => set('open_card', 'sec', Number(e.target.value))} style={{ ...inputStyle, width: 64 }} /> sec
          </label>
        </div>
        <div className="mono" style={note}>On the cover art (or the brand color if there's no cover). With intro music it lasts as long as the music.</div>
      </div>

      <div style={{ marginTop: 14 }}>
        {toggle('end_cta', 'End card — call to action')}
        <div className="row" style={sub}>
          <input value={ec.cta || ''} onChange={(e) => set('end_cta', 'cta', e.target.value)} maxLength={120} placeholder="Call to action" style={{ ...inputStyle, flex: 1, minWidth: 200 }} />
          <input value={ec.website || ''} onChange={(e) => set('end_cta', 'website', e.target.value)} maxLength={120} placeholder="Website" style={{ ...inputStyle, width: 200 }} />
          <input value={ec.phone || ''} onChange={(e) => set('end_cta', 'phone', e.target.value)} maxLength={60} placeholder="Phone" style={{ ...inputStyle, width: 160 }} />
          <label className="row mono" style={{ gap: 6, alignItems: 'center', fontSize: 12 }}>
            <input type="number" min={1} max={15} value={ec.sec || 5} onChange={(e) => set('end_cta', 'sec', Number(e.target.value))} style={{ ...inputStyle, width: 64 }} /> sec
          </label>
        </div>
        <div className="mono" style={note}>Built on top of the end card above (outro image + closing text), or on the brand color if there's no outro image.</div>
      </div>

      <div className="row" style={{ gap: 8, marginTop: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        <button className="btn sm primary" onClick={() => save(o)} disabled={busy || (!dirty && !!full.overlays)}><Icon name="check" size={12} /> {busy ? 'Saving…' : 'Save overlays'}</button>
        {full.overlays && <button className="btn sm" onClick={() => { if (window.confirm('Turn off all overlays for this episode? The next stitch will be plain again.')) save(null); }} disabled={busy}>Turn off overlays</button>}
        {dirty && <span className="mono" style={{ color: 'var(--warn)', fontSize: 11 }}>unsaved changes</span>}
        {msg && <span className="mono" style={{ color: 'var(--text-3)', fontSize: 11 }}>{msg}</span>}
      </div>
    </div>
  );
}

function YourAvatars({ cid }) {
  const [avatars, setAvatars] = useState([]);
  const [orphans, setOrphans] = useState([]);
  const [purging, setPurging] = useState(false);
  const [loading, setLoading] = useState(true);
  const [openLooks, setOpenLooks] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  useEffect(() => {
    if (cid == null) { setLoading(false); return; }
    let live = true; setLoading(true);
    (async () => {
      try {
        const invRes = await api.listClientInvites(cid).catch(() => []);
        const rows = Array.isArray(invRes) ? invRes : (invRes && invRes.invites ? invRes.invites : []);
        const tokens = rows.map((r) => r.token).filter(Boolean);
        const nameByToken = {};
        for (const iv of rows) if (iv.token) nameByToken[iv.token] = iv.label || iv.client_email || null;
        const perToken = await Promise.all(tokens.map((t) => api.listAvatars(t).then((r) => r.avatars || []).catch(() => [])));
        // Masters still in R2 for this client. An avatar whose source recording
        // was deleted is an orphan: it no longer belongs in the pickable list and
        // still eats a HeyGen twin slot, so it is split out for cleanup.
        const recPerToken = await Promise.all(tokens.map((t) => api.listRecordings(t).then((r) => r.recordings || []).catch(() => [])));
        const recSet = new Set(recPerToken.flat().map((rr) => String(rr.id)));
        const seen = new Set(); const kept = []; const orphaned = [];
        for (const a of perToken.flat()) {
          if (!a || !a.heygen_avatar_id) continue;
          if (a.id != null && seen.has(a.id)) continue;
          if (a.id != null) seen.add(a.id);
          const row = { ...a, _name: (a.invite_token && nameByToken[a.invite_token]) || a.name || 'Avatar', _token: a.invite_token || tokens[0] || null };
          if (a.recording_id != null && recSet.has(String(a.recording_id))) kept.push(row);
          else orphaned.push(row);
        }
        if (live) { setAvatars(kept); setOrphans(orphaned); }
      } finally { if (live) setLoading(false); }
    })();
    return () => { live = false; };
  }, [cid, refreshKey]);

  const purgeOrphans = async () => {
    if (!orphans.length) return;
    if (!window.confirm(`Delete ${orphans.length} orphaned avatar${orphans.length === 1 ? '' : 's'} from HeyGen to free the twin cap? This cannot be undone.`)) return;
    setPurging(true);
    try {
      for (const o of orphans) { try { await api.deleteAvatar(o._token, o.id); } catch (e) { /* best-effort per HeyGen delete */ } }
      setRefreshKey((k) => k + 1);
    } finally { setPurging(false); }
  };

  return (
    <div style={{ marginTop: 28 }}>
      <div className="label" style={{ marginBottom: 12 }}>Your Avatars</div>
      {orphans.length > 0 && (
        <div className="mono" style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span>{orphans.length} orphaned {orphans.length === 1 ? 'avatar' : 'avatars'} (source recording deleted) still using HeyGen slots.</span>
          <button className="btn sm" disabled={purging} style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }} onClick={purgeOrphans}>
            <Icon name="close" size={12} /> {purging ? 'Cleaning up\u2026' : 'Clean up orphaned avatars'}
          </button>
        </div>
      )}
      {loading ? (
        <div className="mono" style={{ color: 'var(--text-4)' }}>Loading avatars…</div>
      ) : avatars.length === 0 ? (
        <div className="mono" style={{ color: 'var(--text-4)' }}>No avatars recorded for this client yet.</div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
          {avatars.map((a) => (
            <div key={a.id} className="card card-pad" style={{ textAlign: 'center' }}>
              <div style={{ width: '100%', aspectRatio: '1 / 1', borderRadius: 'var(--r-sm)', overflow: 'hidden', background: 'var(--surface-2)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {a.thumbnail_url ? <img src={a.thumbnail_url} alt={a._name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <Icon name="avatars" size={20} style={{ color: 'var(--text-4)' }} />}
              </div>
              <div style={{ fontSize: 12, fontWeight: 600, marginTop: 6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a._name}</div>
              {a.heygen_group_id && (
                <button className="btn sm" style={{ marginTop: 6 }} onClick={() => setOpenLooks(openLooks === a.id ? null : a.id)}>
                  <Icon name="sliders" size={12} /> Looks
                </button>
              )}
              {openLooks === a.id && <LookPicker avatar={a} onSet={() => { setOpenLooks(null); setRefreshKey((k) => k + 1); }} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function EpisodeEditor({ cid, epId, onChange, assetsBump, scripts }) {
  const [full, setFull] = useState(null);
  const [outs, setOuts] = useState([]);
  const [recordings, setRecordings] = useState([]);
  const [recToken, setRecToken] = useState(null);
  const [twinVids, setTwinVids] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [waveform, setWaveform] = useState({ status: 'none', error: null });
  const [stitchJob, setStitchJob] = useState({ status: 'none', error: null });
  const [bust, setBust] = useState(Date.now());
  const [coverPrompt, setCoverPrompt] = useState('');
  const [coverProvider, setCoverProvider] = useState('openai');
  const [coverOverlay, setCoverOverlay] = useState('');
  const [introMusicPrompt, setIntroMusicPrompt] = useState('');
  const [outroMusicPrompt, setOutroMusicPrompt] = useState('');
  const [musicPrompt, setMusicPrompt] = useState('');
  const [musicMode, setMusicMode] = useState('segment');
  const [assets, setAssets] = useState([]);
  const [airDate, setAirDate] = useState('');
  const [airTime, setAirTime] = useState('');
  const [showSend, setShowSend] = useState(false);
  const [podcastDesc, setPodcastDesc] = useState('');
  const [podcastNumber, setPodcastNumber] = useState('');

  const refresh = () => ep.full(cid, epId).then((f) => {
    setFull(f);
    if (f && f.music_mode) setMusicMode(f.music_mode);
    if (f) { setAirDate(f.air_date || ''); setAirTime(f.air_time || ''); setPodcastDesc(f.description || f.script_description || ''); setPodcastNumber((f.podcast_number || f.script_episode_number || '').toString().replace(/[^\d]/g, '')); }
  }).catch((e) => setErr(e.message));

  // Cover art + Outro card stay image-only, so they keep a filtered list. Every
  // other section takes the full `assets` list (any type) via a single dropdown.
  const isImgAsset = (a) => (a.kind === 'logo' || a.kind === 'background') || /\.(png|jpe?g|webp|gif)$/i.test(a.filename || '');
  const imageAssets = assets.filter(isImgAsset);
  // What a music slot currently holds, for its status badge (audio | video | image).
  const slotKind = (base) => !full ? '' : (full[base + '_video_path'] ? 'video' : (full[base + '_path'] ? 'audio' : (full[base + '_still_path'] ? 'image' : '')));
  const introMusicKind = slotKind('intro_music');
  const introMusicSet = !!introMusicKind;
  const outroMusicKind = slotKind('outro_music');
  const outroMusicSet = !!outroMusicKind;
  const musicKind = slotKind('music');
  const musicSet = !!musicKind;
  // Parsed once per full-episode fetch — human-readable source label per slot
  // (original filename, asset name, avatar cast title…), shown in each
  // section's badge so you can verify what's actually attached before stitching.
  const slotLabels = React.useMemo(() => {
    try { return full && full.slot_labels ? JSON.parse(full.slot_labels) : {}; } catch { return {}; }
  }, [full && full.slot_labels]);
  const applyAsset = async (assetId, slot) => {
    setBusy('asset'); setErr('');
    try { await ep.useAsset(cid, epId, assetId, slot); setBust(Date.now()); await refresh(); }
    catch (e) { setErr(e.message || 'Could not apply asset.'); }
    finally { setBusy(''); }
  };
  const addCutaway = async (part, assetId, startSec) => {
    setBusy('cutaway'); setErr('');
    try { await ep.addCutaway(cid, epId, part, assetId, startSec); await refresh(); }
    catch (e) { setErr(e.message || 'Could not add the cutaway.'); }
    finally { setBusy(''); }
  };
  const removeCutaway = async (cutawayId) => {
    setBusy('cutaway'); setErr('');
    try { await ep.removeCutaway(cid, epId, cutawayId); await refresh(); }
    catch (e) { setErr(e.message || 'Could not remove the cutaway.'); }
    finally { setBusy(''); }
  };

  const [askApprove, setAskApprove] = useState(false);
  const approve = () => setAskApprove(true);
  const doApprove = async (extra) => {
    setBusy('approve'); setErr('');
    try { await ep.approve(cid, epId, 'approved', extra); await refresh(); }
    catch (e) { setErr(e.message || 'Could not approve.'); }
    finally { setBusy(''); }
  };
  const setFormat = async (fmt) => {
    setErr('');
    try { await ep.setMeta(cid, epId, { output_format: fmt }); await refresh(); }
    catch (e) { setErr(e.message || 'Could not set format.'); }
  };
  const saveAspect = async (asp) => {
    setErr('');
    try { await ep.setMeta(cid, epId, { output_aspect: asp }); await refresh(); }
    catch (e) { setErr(e.message || 'Could not set output shape.'); }
  };
  const saveAir = async () => {
    setBusy('air'); setErr('');
    try { await ep.setMeta(cid, epId, { airDate, airTime }); await refresh(); if (onChange) onChange(); }
    catch (e) { setErr(e.message || 'Could not save air date.'); }
    finally { setBusy(''); }
  };
  const savePodcastMeta = async () => {
    setBusy('podcastmeta'); setErr('');
    try { await ep.setMeta(cid, epId, { description: podcastDesc, podcastNumber }); await refresh(); }
    catch (e) { setErr(e.message || 'Could not save podcast details.'); }
    finally { setBusy(''); }
  };
  const verifyChanges = async () => {
    setBusy('verify'); setErr('');
    try { await ep.approve(cid, epId, 'changes_completed'); await refresh(); }
    catch (e) { setErr(e.message || 'Could not mark changes verified.'); }
    finally { setBusy(''); }
  };
  // The "Send to client" button opens a modal with an email field and a note
  // field; the modal's Send calls this with both (note goes into the email).
  const doSend = async (email, note) => {
    setBusy('send'); setErr('');
    try {
      const r = await ep.sendClient(cid, epId, email || undefined, note || undefined);
      setShowSend(false);
      if (r.email && r.email.sent) alert('Sent to client.');
      else alert((r.email && r.email.error ? r.email.error + '\n\n' : '') + 'Review link: ' + r.review_link);
    } catch (e) { setErr(e.message || 'Could not send.'); }
    finally { setBusy(''); }
  };
  const addToPlanner = async () => {
    setBusy('planner'); setErr('');
    try {
      // Linked to this episode so the planner's "Distribute an episode" list picks it up.
      await sched.add(cid, { channel: 'episode', channelName: 'Episode', title: full.title, status: 'draft', episodeId: epId, notes: 'From episode #' + epId });
      alert('Added to planner — find it under “Distribute an episode” in the Planner.');
    }
    catch (e) { setErr(e.message || 'Could not add to planner.'); }
    finally { setBusy(''); }
  };
  const startWaveform = async () => {
    setErr('');
    try {
      const r = await episodeWaveformStart(cid, epId);
      setWaveform({ status: r.status || 'pending', error: null });
    } catch (e) { setErr(e.message || 'Could not start waveform render.'); }
  };

  useEffect(() => {
    setErr('');
    refresh();
    ep.voiceOutputs(cid).then((o) => setOuts(Array.isArray(o) ? o : (o.outputs || []))).catch(() => setOuts([]));
    api.listAssets(cid).then((r) => setAssets((Array.isArray(r) ? r : (r && r.assets ? r.assets : [])).filter((a) => a.hasFile !== false && a.kind !== 'thumb'))).catch(() => setAssets([]));
    clientToken(cid).then((t) => {
      setRecToken(t);
      if (t) {
        rec.list(t).then((d) => setRecordings((d && d.recordings) || [])).catch(() => setRecordings([]));
        video.list(t).then((d) => setTwinVids(((d && d.videos) || []).filter((v) => v.status === 'ready' && v.url))).catch(() => setTwinVids([]));
      }
    }).catch(() => {});
    episodeWaveformStatus(cid, epId).then(setWaveform).catch(() => {});
    ep.stitchStatus(cid, epId).then(setStitchJob).catch(() => {});
  }, [cid, epId]);
  // A thumbnail changed from the Episode assets panel: re-read the covers.
  useEffect(() => { if (assetsBump) { setBust(Date.now()); refresh(); } }, [assetsBump]);

  // Poll while a waveform render is in progress — this can take a while for a
  // long episode, so it runs as a background job rather than blocking a
  // single request/connection.
  useEffect(() => {
    if (waveform.status !== 'pending') return;
    const t = setInterval(() => {
      episodeWaveformStatus(cid, epId).then(setWaveform).catch(() => {});
    }, 4000);
    return () => clearInterval(t);
  }, [waveform.status, cid, epId]);

  // Same for stitching — a long episode's video encode can take several
  // minutes, well past any request/proxy timeout, so it also runs as a
  // background job.
  useEffect(() => {
    if (stitchJob.status !== 'pending') return;
    const t = setInterval(() => {
      ep.stitchStatus(cid, epId).then((r) => {
        setStitchJob(r);
        if (r.status === 'done') { setBust(Date.now()); refresh(); onChange && onChange(); }
      }).catch(() => {});
    }, 4000);
    return () => clearInterval(t);
  }, [stitchJob.status, cid, epId]);

  const doUpload = async (slot, file) => {
    if (!file) return;
    setBusy(slot); setErr('');
    try { await ep.upload(cid, epId, slot, file); if (slot === 'music') await ep.musicMode(cid, epId, musicMode); await refresh(); }
    catch (e) { setErr(e.message); } finally { setBusy(''); }
  };
  const useSynth = async (slot, audioOutputId) => {
    if (!audioOutputId) return;
    setBusy(slot); setErr('');
    try { await ep.useAudio(cid, epId, slot, Number(audioOutputId)); await refresh(); }
    catch (e) { setErr(e.message); } finally { setBusy(''); }
  };
  const useRecording = async (slot, recordingId) => {
    if (!recToken) { setErr('No client token — create an invite first.'); return; }
    setBusy(slot); setErr('');
    try { await ep.useRecording(cid, epId, slot, recordingId, recToken); await refresh(); }
    catch (e) { setErr(e.message); } finally { setBusy(''); }
  };
  const genCover = async () => {
    setBusy('cover'); setErr('');
    try { await ep.genCover(cid, epId, { prompt: coverPrompt, provider: coverProvider, overlayText: coverOverlay, aspect: full.output_aspect || '16:9' }); setBust(Date.now()); await refresh(); }
    catch (e) { setErr(e.message); } finally { setBusy(''); }
  };
  // After a trim / save-to-library: reload the player and the asset dropdowns.
  const afterAudioEdit = async () => {
    setBust(Date.now());
    await refresh();
    api.listAssets(cid).then((r) => setAssets((Array.isArray(r) ? r : (r && r.assets ? r.assets : [])).filter((a) => a.hasFile !== false && a.kind !== 'thumb'))).catch(() => {});
  };
  const genIntroMusic = async () => {
    setBusy('intro_music'); setErr('');
    try { await ep.genIntroMusic(cid, epId, introMusicPrompt); await refresh(); }
    catch (e) { setErr(e.message); } finally { setBusy(''); }
  };
  const genOutroMusic = async () => {
    setBusy('outro_music'); setErr('');
    try { await ep.genOutroMusic(cid, epId, outroMusicPrompt); await refresh(); }
    catch (e) { setErr(e.message); } finally { setBusy(''); }
  };
  const genMusic = async () => {
    setBusy('music'); setErr('');
    try { await ep.genMusic(cid, epId, { prompt: musicPrompt, mode: musicMode }); await refresh(); }
    catch (e) { setErr(e.message); } finally { setBusy(''); }
  };
  // Body music mode (segment/bed) saves immediately on selection — deferring
  // it behind a separate "Save" button left a window where picking any other
  // asset in between (which also calls refresh()) reset this dropdown back to
  // whatever mode was last saved, making the pick look like it "reverted".
  const setBodyMusicMode = async (mode) => {
    setMusicMode(mode);
    setBusy('music'); setErr('');
    try { await ep.musicMode(cid, epId, mode); await refresh(); }
    catch (e) { setErr(e.message); } finally { setBusy(''); }
  };
  const useVideo = async (slot, videoUrl, label) => {
    setBusy(slot); setErr('');
    try { await ep.useVideo(cid, epId, slot, videoUrl, label); await refresh(); }
    catch (e) { setErr(e.message || 'Could not attach video.'); } finally { setBusy(null); }
  };
  const [lightbox, setLightbox] = useState(false);
  const [outroText, setOutroText] = useState('');
  useEffect(() => { setOutroText(full?.outro_text || ''); }, [full?.outro_text]);
  const saveOutroText = async () => {
    setBusy('outro_text'); setErr('');
    try { await ep.outroText(cid, epId, outroText); await refresh(); }
    catch (e) { setErr(e.message || 'Could not save outro text.'); } finally { setBusy(null); }
  };
  const setStillSec = async (slot, seconds) => {
    setErr('');
    try { await ep.stillSec(cid, epId, slot, seconds); await refresh(); }
    catch (e) { setErr(e.message || 'Could not set image duration.'); }
  };
  const clearSlot = async (slot) => {
    if (!window.confirm('Clear this section?')) return;
    setBusy(slot); setErr('');
    try { await ep.clearSlot(cid, epId, slot); setBust(Date.now()); await refresh(); }
    catch (e) { setErr(e.message || 'Could not clear.'); } finally { setBusy(null); }
  };
  const clearVideo = async (slot) => {
    setBusy(slot); setErr('');
    try { await ep.clearVideo(cid, epId, slot); await refresh(); }
    catch (e) { setErr(e.message || 'Could not clear video.'); } finally { setBusy(null); }
  };

  // A video episode only opens with something (an intro video/image/voice, intro music, or the Overlays
  // opening card) if one of those was set — otherwise it starts straight on the body (E4 Elite Exteriors).
  const hasOpening = !!(full && (full.intro_path || full.intro_video_path || full.intro_still_path || full.intro_music_path || full.intro_music_video_path || full.intro_music_still_path || (full.overlays && full.overlays.openCard)));
  const isVideoOut = !!full && (full.output_format || 'video') !== 'audio';
  const stitch = async () => {
    setErr('');
    if (isVideoOut && !hasOpening && !window.confirm('Nothing is set up to open this episode: no Intro video, image or voice, no intro music, and no Overlays opening card.\n\nIt will start straight on the body.\n\nStitch anyway? (Cancel to add the cover art or an intro first.)')) return;
    try {
      const r = await ep.stitch(cid, epId);
      setStitchJob({ status: r.status || 'pending', error: null });
    } catch (e) { setErr(e.message); }
  };

  if (!full) return <div className="mono" style={{ color: 'var(--text-3)' }}>Loading episode…</div>;
  if (full.output_format === 'static') {
    const reloadAssets = () => api.listAssets(cid).then((r) => setAssets((Array.isArray(r) ? r : (r && r.assets ? r.assets : [])).filter((a) => a.hasFile !== false && a.kind !== 'thumb'))).catch(() => {});
    return (
      <StaticPostEditor key={full.id} cid={cid} epId={epId} full={full} assets={assets} scripts={scripts}
        onAssetsChanged={reloadAssets} onSaved={() => { refresh(); if (onChange) onChange(); }}
        onFormat={async (fmt) => { await setFormat(fmt); if (onChange) onChange(); }} />
    );
  }
  const audioOpts = outs.map((o) => ({ id: o.id, label: (o.text || '').slice(0, 40) || ('output ' + o.id) }));

  return (
    <div className="card card-pad">
      <h2 style={{ fontFamily: 'var(--f-display)', fontSize: 22, margin: '0 0 12px' }}>Producing: {epTitle(full)}</h2>
      {err && <div className="mono" style={{ color: 'var(--accent)', marginBottom: 10 }}>{err}</div>}

      {/* Final format first — decides which renders run, so an audiogram never
          pays for a video render it will not use. */}
      <div className="card card-pad" style={{ marginBottom: 10 }}>
        <div className="label" style={{ marginBottom: 8 }}>FINAL FORMAT · choose before stitching</div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {[['audiogram', 'Audiogram'], ['video', 'Video avatar'], ['audio', 'Audio only'], ['static', 'Static post']].map(([k, lab]) => (
            <button key={k} className="btn sm" onClick={() => { if (k === 'static' && !window.confirm('Make this a static post (images + caption, no video)? Its recordings and settings are kept.')) return; setFormat(k); if (k === 'static' && onChange) onChange(); }}
              style={{
                background: (full.output_format || 'video') === k ? 'var(--surface-2)' : 'transparent',
                borderColor: (full.output_format || 'video') === k ? 'var(--accent)' : 'var(--border)',
                color: (full.output_format || 'video') === k ? 'var(--text)' : 'var(--text-2)',
              }}>{lab}</button>
          ))}
          <span className="mono" style={{ fontSize: 12, color: 'var(--text-4)', alignSelf: 'center' }}>
            {(full.output_format || 'video') === 'audiogram' ? 'Stitches audio, then renders the waveform video automatically.'
              : (full.output_format || 'video') === 'audio' ? 'Stitches the podcast audio only.'
              : 'Stitches audio and the full avatar video.'}
          </span>
        </div>
        {(full.output_format || 'video') !== 'audio' && (
          <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
            <div className="label" style={{ marginBottom: 8 }}>FORMAT · output shape</div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {[['16:9', 'Horizontal', '1920×1080'], ['9:16', 'Vertical', '1080×1920'], ['1:1', 'Square', '1920×1920']].map(([k, lab, dim]) => (
                <button key={k} className="btn sm" onClick={() => saveAspect(k)}
                  style={{
                    background: (full.output_aspect || '16:9') === k ? 'var(--surface-2)' : 'transparent',
                    borderColor: (full.output_aspect || '16:9') === k ? 'var(--accent)' : 'var(--border)',
                    color: (full.output_aspect || '16:9') === k ? 'var(--text)' : 'var(--text-2)',
                  }}>{lab} <span className="mono" style={{ fontSize: 10, opacity: 0.7 }}>{dim}</span></button>
              ))}
              <span className="mono" style={{ fontSize: 12, color: 'var(--text-4)', alignSelf: 'center' }}>Clips fill this shape; off-shape clips are cropped, not letterboxed.</span>
            </div>
          </div>
        )}
      </div>

      <div className="card card-pad" style={{ marginBottom: 10 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>Cover art</div>
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            {imageAssets.length > 0 && (
              <select value="" onChange={(e) => { if (e.target.value) applyAsset(Number(e.target.value), 'cover'); }} style={{ ...inputStyle, width: 170 }}>
                <option value="">Brief asset…</option>
                {imageAssets.map((a) => <option key={a.id} value={a.id}>{(a.kind ? a.kind + ' · ' : '') + (a.filename || ('asset ' + a.id))}</option>)}
              </select>
            )}
            {full.cover_path && <button className="btn sm" onClick={() => clearSlot('cover')}>Clear</button>}
            <span className="badge" title={slotLabels.cover || ''} style={{ color: full.cover_path ? 'var(--ok)' : 'var(--text-4)' }}>{full.cover_path ? ('set' + (slotLabels.cover ? ' · ' + slotLabels.cover : '')) : 'none'}</span>
          </div>
        </div>
        {full.cover_path && (() => {
          const dims = { '1:1': [150, 150], '9:16': [120, 213], '16:9': [213, 120] }[full.output_aspect || '16:9'] || [213, 120];
          return <img src={ep.coverUrl(cid, epId) + '?b=' + bust} alt="cover" title="Click to view full size" onClick={() => setLightbox('cover')} style={{ cursor: 'zoom-in', width: dims[0], height: dims[1], objectFit: 'cover', borderRadius: 8, border: '1px solid var(--border)', marginTop: 10 }} />;
        })()}
        <div className="mono" style={{ color: 'var(--text-4)', fontSize: 11, marginTop: 10 }}>
          Sized for the episode's own output shape ({full.output_aspect || '16:9'}) — set that under FORMAT above.
        </div>
        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          <input value={coverPrompt} onChange={(e) => setCoverPrompt(e.target.value)} placeholder="Describe the cover (AI)" style={{ ...inputStyle, flex: 1, minWidth: 200 }} />
          <select value={coverProvider} onChange={(e) => setCoverProvider(e.target.value)} style={{ ...inputStyle, width: 150 }}>
            <option value="openai">OpenAI</option>
            <option value="imagen">Imagen</option>
            <option value="mock">Mock (free)</option>
          </select>
          <button className="btn sm" onClick={genCover} disabled={busy === 'cover'}><Icon name="sparkle" size={12} /> {busy === 'cover' ? 'Generating…' : 'Generate'}</button>
        </div>
        <input value={coverOverlay} onChange={(e) => setCoverOverlay(e.target.value)} placeholder="Optional title to overlay" style={{ ...inputStyle, marginTop: 8 }} />
        <div className="row" style={{ gap: 8, marginTop: 8 }}>
          <input type="file" accept="image/*" onChange={(e) => doUpload('cover', e.target.files[0])} style={{ fontSize: 12, maxWidth: 220 }} />
        </div>
      </div>

      <div className="card card-pad" style={{ marginBottom: 10 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>Intro music <span className="mono" style={{ color: 'var(--text-4)' }}>(plays first, over the cover art)</span></div>
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            {introMusicSet && <button className="btn sm" onClick={() => clearSlot('intro_music')}>Clear</button>}
            <span className="badge" title={slotLabels.intro_music || ''} style={{ color: introMusicSet ? 'var(--ok)' : 'var(--text-4)' }}>{introMusicSet ? (introMusicKind + (slotLabels.intro_music ? ' · ' + slotLabels.intro_music : '')) : 'none'}</span>
          </div>
        </div>
        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          {assets.length > 0 && (
            <select value="" onChange={(e) => { if (e.target.value) applyAsset(Number(e.target.value), 'intro_music'); }} style={{ ...inputStyle, width: 200 }}>
              <option value="">Client asset…</option>
              {assets.map((a) => <option key={a.id} value={a.id}>{(a.kind ? a.kind + ' · ' : '') + (a.filename || ('asset ' + a.id))}</option>)}
            </select>
          )}
          <input value={introMusicPrompt} onChange={(e) => setIntroMusicPrompt(e.target.value)} placeholder="Describe the music — mood, no artist names" style={{ ...inputStyle, flex: 1, minWidth: 200 }} />
          <button className="btn sm" onClick={genIntroMusic} disabled={busy === 'intro_music'}><Icon name="sparkle" size={12} /> Generate</button>
          <input type="file" onChange={(e) => doUpload('intro_music', e.target.files[0])} title="Upload an audio file" style={{ fontSize: 12, maxWidth: 200 }} />
        </div>
        {full.intro_music_path && <audio controls src={ep.slotUrl(cid, epId, 'intro_music') + '?b=' + bust} style={{ width: '100%', marginTop: 8 }} />}
        {full.intro_music_path && <AudioTrimBar cid={cid} epId={epId} slot="intro_music" onChanged={afterAudioEdit} />}
        {!full.intro_music_path && introMusicSet && <div className="mono" style={{ color: 'var(--ok)', marginTop: 8 }}>● {introMusicKind} set</div>}
      </div>

      {/* Podcast art (square 1:1) — used ONLY for the Transistor podcast episode
          image. Separate from the video cover above. */}
      <div className="card card-pad" style={{ marginBottom: 10 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>Podcast (Transistor) <span className="mono" style={{ color: 'var(--text-4)' }}>— square art, description &amp; episode #</span></div>
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            {full.podcast_image_path && <button className="btn sm" onClick={async () => { try { await ep.clearPodcastImage(cid, epId); setBust(Date.now()); await refresh(); } catch (err) { setErr(err.message || 'Could not clear.'); } }}>Clear</button>}
            <span className="badge" style={{ color: full.podcast_image_path ? 'var(--ok)' : 'var(--text-4)' }}>{full.podcast_image_path ? 'set' : 'none'}</span>
          </div>
        </div>
        {full.podcast_image_path && (
          <img src={ep.podcastImageUrl(cid, epId) + '?b=' + bust} alt="podcast art" style={{ width: 150, height: 150, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--border)', marginTop: 10 }} />
        )}
        <div className="mono" style={{ color: 'var(--text-4)', fontSize: 11, marginTop: 8 }}>Upload a square image (1:1, ideally 1400–3000px). If none is set, the video cover is used.</div>
        <div className="row" style={{ gap: 8, marginTop: 8 }}>
          <input type="file" accept="image/*" onChange={async (e) => { const f = e.target.files[0]; if (!f) return; setBusy('podcastart'); setErr(''); try { await ep.uploadPodcastImage(cid, epId, f); setBust(Date.now()); await refresh(); } catch (err) { setErr(err.message || 'Upload failed.'); } finally { setBusy(''); } }} style={{ fontSize: 12, maxWidth: 220 }} />
          {busy === 'podcastart' && <span className="mono" style={{ color: 'var(--text-4)', fontSize: 12 }}>Uploading…</span>}
        </div>

        {/* Description + episode number sent to Transistor at publish. These are
            what actually populate the podcast episode — edit them here. */}
        <div style={{ borderTop: '1px solid var(--border)', marginTop: 12, paddingTop: 12 }}>
          <label className="col" style={{ gap: 4 }}>
            <span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>Podcast description (sent to Transistor)</span>
            <textarea value={podcastDesc} onChange={(e) => setPodcastDesc(e.target.value)} rows={4} placeholder="Episode description for the podcast…" style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }} />
          </label>
          <div className="row" style={{ gap: 8, marginTop: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <label className="col" style={{ gap: 4 }}>
              <span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>Episode #</span>
              <input value={podcastNumber} onChange={(e) => setPodcastNumber(e.target.value.replace(/[^\d]/g, ''))} placeholder="e.g. 12" style={{ ...inputStyle, width: 90 }} />
            </label>
            <button className="btn sm primary" disabled={busy === 'podcastmeta'} onClick={savePodcastMeta}><Icon name="check" size={12} /> {busy === 'podcastmeta' ? 'Saving…' : 'Save podcast details'}</button>
          </div>
          <div className="mono" style={{ color: 'var(--text-4)', fontSize: 11, marginTop: 6 }}>Set these before publishing to Transistor. Publish creates a new podcast episode each time.</div>
        </div>
      </div>

      {lightbox && (
        <div onClick={() => setLightbox(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(20,17,15,0.8)', display: 'grid', placeItems: 'center', padding: 24, zIndex: 200, cursor: 'zoom-out' }}>
          <img src={(lightbox === 'outro' ? ep.outroImageUrl(cid, epId) : ep.coverUrl(cid, epId)) + '?b=' + bust} alt="full size" style={{ maxWidth: '92vw', maxHeight: '92vh', borderRadius: 10, border: '1px solid var(--border)' }} />
        </div>
      )}

      <SlotCard name="intro" label="Intro — content (video or image)" pathField="intro_path" full={full} busy={busy} audioOpts={audioOpts} recordings={recordings} avatarVideos={twinVids} assets={assets} onUseAsset={applyAsset} onStillSec={setStillSec} onUpload={doUpload} onSynth={useSynth} onUseRecording={useRecording} onUseVideo={useVideo} onClearVideo={clearVideo} onClearSlot={clearSlot} />

      <div className="card card-pad" style={{ marginBottom: 10 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>Body music</div>
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            {musicSet && <button className="btn sm" onClick={() => clearSlot('music')}>Clear</button>}
            <span className="badge" title={slotLabels.music || ''} style={{ color: musicSet ? 'var(--ok)' : 'var(--text-4)' }}>{musicSet ? (musicKind + ' (' + (full.music_mode || 'segment') + ')' + (slotLabels.music ? ' · ' + slotLabels.music : '')) : 'none'}</span>
          </div>
        </div>
        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          <select value={musicMode} onChange={(e) => setBodyMusicMode(e.target.value)} disabled={busy === 'music'} style={{ ...inputStyle, width: 240 }}>
            <option value="segment">Segment (before body)</option>
            <option value="bed">Bed (under narration)</option>
          </select>
          {assets.length > 0 && (
            <select value="" onChange={(e) => { if (e.target.value) applyAsset(Number(e.target.value), 'music'); }} style={{ ...inputStyle, width: 200 }}>
              <option value="">Client asset…</option>
              {assets.map((a) => <option key={a.id} value={a.id}>{(a.kind ? a.kind + ' · ' : '') + (a.filename || ('asset ' + a.id))}</option>)}
            </select>
          )}
          <input value={musicPrompt} onChange={(e) => setMusicPrompt(e.target.value)} placeholder="Describe the music — mood, no artist names" style={{ ...inputStyle, flex: 1, minWidth: 200 }} />
          <button className="btn sm" onClick={genMusic} disabled={busy === 'music'}><Icon name="sparkle" size={12} /> Generate</button>
          <input type="file" onChange={(e) => doUpload('music', e.target.files[0])} title="Upload any file — audio, image, or video" style={{ fontSize: 12, maxWidth: 200 }} />
        </div>
        {full.music_path && <audio controls src={ep.slotUrl(cid, epId, 'music') + '?b=' + bust} style={{ width: '100%', marginTop: 8 }} />}
        {!full.music_path && musicSet && <div className="mono" style={{ color: 'var(--ok)', marginTop: 8 }}>● {musicKind} set</div>}
      </div>

      <SlotCard name="body" label="Main recording (required)" pathField="body_path" full={full} busy={busy} audioOpts={audioOpts} recordings={recordings} avatarVideos={twinVids} assets={assets} onUseAsset={applyAsset} onStillSec={setStillSec} onUpload={doUpload} onSynth={useSynth} onUseRecording={useRecording} onUseVideo={useVideo} onClearVideo={clearVideo} onClearSlot={clearSlot} />
      <CutawayCard part="body" videoPathField="body_video_path" full={full} assets={assets} busy={busy === 'cutaway'} onAdd={addCutaway} onRemove={removeCutaway} />
      <SlotCard name="body2" label="Main recording — Part 2 (optional)" pathField="body2_path" full={full} busy={busy} audioOpts={audioOpts} recordings={recordings} avatarVideos={twinVids} assets={assets} onUseAsset={applyAsset} onStillSec={setStillSec} onUpload={doUpload} onSynth={useSynth} onUseRecording={useRecording} onUseVideo={useVideo} onClearVideo={clearVideo} onClearSlot={clearSlot} />
      <CutawayCard part="body2" videoPathField="body2_video_path" full={full} assets={assets} busy={busy === 'cutaway'} onAdd={addCutaway} onRemove={removeCutaway} />
      <SlotCard name="body3" label="Main recording — Part 3 (optional)" pathField="body3_path" full={full} busy={busy} audioOpts={audioOpts} recordings={recordings} avatarVideos={twinVids} assets={assets} onUseAsset={applyAsset} onStillSec={setStillSec} onUpload={doUpload} onSynth={useSynth} onUseRecording={useRecording} onUseVideo={useVideo} onClearVideo={clearVideo} onClearSlot={clearSlot} />
      <CutawayCard part="body3" videoPathField="body3_video_path" full={full} assets={assets} busy={busy === 'cutaway'} onAdd={addCutaway} onRemove={removeCutaway} />
      <SlotCard name="outro" label="Outro — content (video or image)" pathField="outro_path" full={full} busy={busy} audioOpts={audioOpts} recordings={recordings} avatarVideos={twinVids} assets={assets} onUseAsset={applyAsset} onStillSec={setStillSec} onUpload={doUpload} onSynth={useSynth} onUseRecording={useRecording} onUseVideo={useVideo} onClearVideo={clearVideo} onClearSlot={clearSlot} />

      <div className="card card-pad" style={{ marginBottom: 10 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>Outro music <span className="mono" style={{ color: 'var(--text-4)' }}>(mixed as a bed under the outro's own audio)</span></div>
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            {outroMusicSet && <button className="btn sm" onClick={() => clearSlot('outro_music')}>Clear</button>}
            <span className="badge" title={slotLabels.outro_music || ''} style={{ color: outroMusicSet ? 'var(--ok)' : 'var(--text-4)' }}>{outroMusicSet ? (outroMusicKind + (slotLabels.outro_music ? ' · ' + slotLabels.outro_music : '')) : 'none'}</span>
          </div>
        </div>
        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          {assets.length > 0 && (
            <select value="" onChange={(e) => { if (e.target.value) applyAsset(Number(e.target.value), 'outro_music'); }} style={{ ...inputStyle, width: 200 }}>
              <option value="">Client asset…</option>
              {assets.map((a) => <option key={a.id} value={a.id}>{(a.kind ? a.kind + ' · ' : '') + (a.filename || ('asset ' + a.id))}</option>)}
            </select>
          )}
          <input value={outroMusicPrompt} onChange={(e) => setOutroMusicPrompt(e.target.value)} placeholder="Describe the music — mood, no artist names" style={{ ...inputStyle, flex: 1, minWidth: 200 }} />
          <button className="btn sm" onClick={genOutroMusic} disabled={busy === 'outro_music'}><Icon name="sparkle" size={12} /> Generate</button>
          <input type="file" onChange={(e) => doUpload('outro_music', e.target.files[0])} title="Upload an audio file" style={{ fontSize: 12, maxWidth: 200 }} />
        </div>
        {full.outro_music_path && <audio controls src={ep.slotUrl(cid, epId, 'outro_music') + '?b=' + bust} style={{ width: '100%', marginTop: 8 }} />}
        {full.outro_music_path && <AudioTrimBar cid={cid} epId={epId} slot="outro_music" onChanged={afterAudioEdit} />}
        {!full.outro_music_path && outroMusicSet && <div className="mono" style={{ color: 'var(--ok)', marginTop: 8 }}>● {outroMusicKind} set</div>}
      </div>

      <div className="card card-pad" style={{ marginBottom: 10 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>Outro card <span className="mono" style={{ color: 'var(--text-4)' }}>(closing image + text, 3 sec at the end)</span></div>
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            {imageAssets.length > 0 && (
              <select value="" onChange={(e) => { if (e.target.value) applyAsset(Number(e.target.value), 'outro_image'); }} style={{ ...inputStyle, width: 170 }}>
                <option value="">Brief asset…</option>
                {imageAssets.map((a) => <option key={a.id} value={a.id}>{(a.kind ? a.kind + ' · ' : '') + (a.filename || ('asset ' + a.id))}</option>)}
              </select>
            )}
            {full.outro_image_path && <button className="btn sm" onClick={() => clearSlot('outro_image')}>Clear</button>}
            <span className="badge" style={{ color: full.outro_image_path ? 'var(--ok)' : 'var(--text-4)' }}>{full.outro_image_path ? 'set' : 'none'}</span>
          </div>
        </div>
        {full.outro_image_path && (
          <img src={ep.outroImageUrl(cid, epId) + '?b=' + bust} alt="outro card" title="Click to view full size" onClick={() => setLightbox('outro')} style={{ cursor: 'zoom-in', width: 150, height: 150, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--border)', marginTop: 10 }} />
        )}
        <div className="row" style={{ gap: 8, marginTop: 10 }}>
          <input type="file" accept="image/*" onChange={(e) => doUpload('outro_image', e.target.files[0])} style={{ fontSize: 12, maxWidth: 220 }} />
        </div>
        <textarea value={outroText} onChange={(e) => setOutroText(e.target.value)} maxLength={240}
          placeholder="Optional closing text — line breaks are kept"
          style={{ ...inputStyle, marginTop: 8, minHeight: 60, resize: 'vertical', fontFamily: 'inherit' }} />
        <div className="row" style={{ gap: 8, marginTop: 8, alignItems: 'center' }}>
          <button className="btn sm" onClick={saveOutroText} disabled={busy === 'outro_text'}><Icon name="check" size={12} /> {busy === 'outro_text' ? 'Saving…' : 'Save text'}</button>
          <span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>{outroText.length}/240</span>
        </div>
      </div>

      {/* keyed on the episode so the form starts fresh when another episode opens */}
      <OverlaysCard key={epId} cid={cid} epId={epId} full={full} onSaved={refresh} />

      <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
        <a className="btn" href={full.output_path ? (full.video_output_path ? ep.videoFileUrl(cid, epId) + '?b=' + bust : ep.fileUrl(cid, epId) + '?b=' + bust) : undefined}
          target="_blank" rel="noreferrer"
          onClick={(ev) => { if (!full.output_path) ev.preventDefault(); }}
          style={{ opacity: full.output_path ? 1 : 0.5, pointerEvents: full.output_path ? 'auto' : 'none' }}>
          <Icon name="play" size={13} /> Preview finished episode
        </a>
        <button className="btn primary" onClick={stitch} disabled={stitchJob.status === 'pending' || !full.body_path}>
          <Icon name="sparkle" size={13} /> {stitchJob.status === 'pending' ? 'Stitching… (can take a few minutes for a long episode)' : 'STITCH DA BITCH'}
        </button>
      </div>
      {stitchJob.status === 'error' && <div className="mono" style={{ color: 'var(--accent)', marginTop: 6 }}>{stitchJob.error || 'Stitch failed.'}</div>}
      {!full.body_path && <div className="mono" style={{ color: 'var(--text-4)', marginTop: 6 }}>Set a body recording before stitching.</div>}
      {full.body_path && isVideoOut && !hasOpening && (
        <div className="mono" style={{ color: 'var(--warn)', marginTop: 6, fontSize: 12 }}>
          ⚠ No opening set — this episode will start straight on the body. Add an Intro (video, image or voice), intro music, or an Overlays opening card to open with the cover art.
        </div>
      )}

      {full.output_path && (
        <div style={{ marginTop: 12 }}>
          <span className="badge" style={{ color: 'var(--ok)' }}>✓ produced</span>
          {full.stitched_at && <span className="mono" style={{ fontSize: 11, color: 'var(--text-4)', marginLeft: 6 }}>{fmtWhen(full.stitched_at)}</span>}
          {full.approval_status === 'approved' && <span className="badge" style={{ color: 'var(--ok)', marginLeft: 6 }}>approved</span>}
          {full.approval_status === 'approved_with_changes' && <span className="badge" style={{ color: 'var(--ok)', marginLeft: 6 }}>approved w/ changes</span>}
          {full.approval_status === 'changes_requested' && <span className="badge" style={{ color: 'var(--accent)', marginLeft: 6 }}>changes requested</span>}
          {full.approval_status === 'changes_completed' && <span className="badge" style={{ color: 'var(--warn)', marginLeft: 6 }}>changes verified</span>}
          {(full.approval_sent_at || full.approval_approved_at || full.changes_verified_at) && (
            <div className="mono" style={{ fontSize: 11, color: 'var(--text-4)', marginTop: 4 }}>
              {full.approval_sent_at ? 'sent ' + String(full.approval_sent_at).slice(0, 10) : ''}
              {full.approval_approved_at ? (full.approval_sent_at ? ' · ' : '') + 'approved ' + fmtStamp(full.approval_approved_at) : ''}
              {full.changes_verified_at ? ((full.approval_sent_at || full.approval_approved_at) ? ' · ' : '') + 'changes verified ' + fmtStamp(full.changes_verified_at) : ''}
              {full.approval_by ? ' · by ' + full.approval_by : ''}{full.approval_method ? ' · via ' + approvalMethodLabel(full.approval_method).toLowerCase() : ''}{full.approval_method_note ? ' (' + full.approval_method_note + ')' : ''}
            </div>
          )}
          {full.approval_comment && (full.approval_status === 'changes_requested' || full.approval_status === 'approved_with_changes') && (
            <div style={{ fontSize: 12, color: 'var(--text-3)', background: 'var(--surface-2)', borderRadius: 6, padding: '6px 8px', marginTop: 6 }}>
              <strong>Client notes:</strong> {full.approval_comment}
            </div>
          )}
          {full.video_output_path && (
            <video controls src={ep.videoFileUrl(cid, epId) + '?b=' + bust}
              style={{ display: 'block', width: '100%', maxWidth: 480, maxHeight: '70vh', objectFit: 'contain', marginTop: 8, borderRadius: 8, background: '#000' }} />
          )}
          <audio controls src={ep.fileUrl(cid, epId) + '?b=' + bust} style={{ width: '100%', marginTop: 8 }} />
          <div className="row" style={{ gap: 8, marginTop: 8 }}>
            {full.video_output_path && <button className="btn sm" onClick={() => downloadWithPrompt(ep.videoFileUrl(cid, epId), (full.title || 'episode').replace(/[^\w-]+/g, '_') + '.mp4')}><Icon name="download" size={12} /> Download video</button>}
            <button className="btn sm" onClick={() => downloadWithPrompt(ep.fileUrl(cid, epId), (full.title || 'episode').replace(/[^\w-]+/g, '_') + '.mp3')}><Icon name="download" size={12} /> Download audio</button>
            {waveform.status === 'ready' ? (
              <>
                <button className="btn sm" onClick={() => downloadWithPrompt(episodeWaveformFileUrl(cid, epId), (full.title || 'episode').replace(/[^\w-]+/g, '_') + '-waveform.mp4')}><Icon name="download" size={12} /> Download waveform video</button>
                <button className="btn sm" onClick={startWaveform}><Icon name="mic" size={12} /> Re-render</button>
              </>
            ) : (
              <button className="btn sm" disabled={waveform.status === 'pending'} onClick={startWaveform}>
                <Icon name="mic" size={12} /> {waveform.status === 'pending' ? 'Rendering waveform… (can take a few minutes for a long episode)' : 'Waveform video'}
              </button>
            )}
            {waveform.status === 'error' && <span className="mono" style={{ color: 'var(--accent)', fontSize: 12 }}>{waveform.error || 'Waveform render failed.'}</span>}
          </div>
          <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button className="btn sm" disabled={busy === 'approve'} onClick={approve}><Icon name="check" size={12} /> {full.approval_status === 'approved' ? 'Approved' : 'Approve'}</button>
            {full.approval_status === 'changes_requested' && (
              <button className="btn sm" disabled={busy === 'verify'} onClick={verifyChanges} style={{ borderColor: 'var(--warn)', color: 'var(--warn)' }}><Icon name="check" size={12} /> Changes verified</button>
            )}
            <button className="btn sm" disabled={busy === 'send'} onClick={() => { setErr(''); setShowSend(true); }}><Icon name="send" size={12} /> {busy === 'send' ? 'Sending…' : (full.approval_sent_at ? 'Email to client again' : 'Email to client')}</button>
            <button className="btn sm" disabled={busy === 'planner'} onClick={addToPlanner}><Icon name="history" size={12} /> Add to planner</button>
          </div>
          {/* Air date/time — record when the episode aired or was distributed. */}
          <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
            <div className="label" style={{ marginBottom: 8 }}>AIR DATE</div>
            <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <label className="col" style={{ gap: 4 }}><span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>Date aired / distributed</span>
                <input type="date" value={airDate} onChange={(e) => setAirDate(e.target.value)} style={{ ...inputStyle, width: 170 }} /></label>
              <label className="col" style={{ gap: 4 }}><span className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>Time</span>
                <input type="time" value={airTime} onChange={(e) => setAirTime(e.target.value)} style={{ ...inputStyle, width: 130 }} /></label>
              <button className="btn sm" disabled={busy === 'air'} onClick={saveAir}><Icon name="check" size={12} /> {busy === 'air' ? 'Saving…' : 'Save air date'}</button>
              {(airDate || airTime) && <button className="btn sm" disabled={busy === 'air'} onClick={() => { setAirDate(''); setAirTime(''); }} title="Clear">✕</button>}
            </div>
            {(full.air_date || full.air_time) && (
              <div className="mono" style={{ color: 'var(--ok)', fontSize: 11, marginTop: 6 }}>Aired {fmtAired(full.air_date, full.air_time)}</div>
            )}
          </div>
        </div>
      )}

      {/* Team notes — private to the team, dashboard-only, never published.
          Shared with the script this episode was built from. */}
      <NotesThread clientId={cid} episodeId={epId} />

      <ApprovalMethodModal open={askApprove} title={epTitle(full)} busy={busy === 'approve'} onClose={() => setAskApprove(false)} onConfirm={async (x) => { setAskApprove(false); await doApprove(x); }} />
      <SendReviewModal optional open={showSend} title={epTitle(full)} busy={busy === 'send'} onSend={doSend} onClose={() => setShowSend(false)} />

      <YourAvatars cid={cid} />
    </div>
  );
}

// Prefix the linked script's episode number to the title (E1 - …). If the title
// already carries an E# prefix (baked in by castTitleFor upstream), leave it be.
function epTitle(e) {
  const t = (e && e.title) || 'Untitled episode';
  if (/^E\d+\s*[-–]/i.test(t.trim())) return t;
  if (e && e.episode_number != null && String(e.episode_number).trim() !== '') {
    return `E${String(e.episode_number).trim()} - ${t}`;
  }
  return t;
}

function EpRow({ cid, e, active, onOpen, onRemove, onArchive, onBundle }) {
  return (
    <div className="card" onClick={onOpen}
      style={{ padding: 10, cursor: 'pointer', border: '1px solid ' + (active ? 'var(--accent)' : 'var(--border)'), background: active ? 'var(--surface-2)' : 'var(--surface)' }}>
      <div className="row" style={{ gap: 10, alignItems: 'center' }}>
        <div style={{ width: 48, height: 48, borderRadius: 6, background: 'var(--surface-2)', overflow: 'hidden', flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {e.hasCover ? <img src={ep.coverUrl(cid, e.id)} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <Icon name="play" size={16} style={{ color: 'var(--text-4)' }} />}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontWeight: 600, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {e.job_number ? <span className="mono" style={{ fontSize: 10, fontWeight: 400, color: 'var(--text-3)', border: '1px solid var(--border)', borderRadius: 4, padding: '0 4px', marginRight: 5 }}>Job {e.job_number}</span> : null}
            {epTitle(e)}
          </div>
          {active && (
            <>
              <div className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>
                {String(e.created_at || '').slice(0, 10)} · {e.status || 'draft'}{e.hasOutput ? ' · produced' : ''}
              </div>
              {(e.air_date || e.air_time) && (
                <div className="mono" style={{ color: 'var(--ok)', fontSize: 11, marginTop: 2 }}>
                  <Icon name="check" size={10} /> Aired {fmtAired(e.air_date, e.air_time)}
                </div>
              )}
            </>
          )}
        </div>
        {/* Chevron shows collapsed/expanded; click the row to toggle. */}
        <Icon name="arrow-r" size={14} style={{ color: 'var(--text-4)', flex: 'none', transform: active ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }} />
      </div>
      {active && (
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 8 }} onClick={(ev) => ev.stopPropagation()}>
        <button className="btn sm" onClick={onOpen}>{active ? 'Close' : 'Open'}</button>
        {e.hasOutput && <button className="btn sm" onClick={() => downloadWithPrompt(ep.videoFileUrl(cid, e.id), (e.title || 'episode').replace(/[^\w-]+/g, '_') + '.mp4')}><Icon name="download" size={12} /> Video</button>}
        {e.hasOutput && <button className="btn sm" onClick={() => downloadWithPrompt(ep.fileUrl(cid, e.id), (e.title || 'episode').replace(/[^\w-]+/g, '_') + '.mp3')}><Icon name="download" size={12} /> Audio</button>}
        {onBundle && e.episode_number != null && String(e.episode_number).trim() !== '' && (
          <button className="btn sm" onClick={onBundle} title="Download a .zip of the whole episode number — all its videos, scripts, and thumbnail"><Icon name="download" size={12} /> Bundle</button>
        )}
        {onArchive && <button className="btn sm" onClick={onArchive} title="Download a .zip backup (media + manifest), then delete"><Icon name="download" size={12} /> Archive</button>}
        <button className="btn sm" style={{ color: 'var(--accent)' }} onClick={onRemove}><Icon name="close" size={12} /> Delete</button>
      </div>
      )}
    </div>
  );
}

// ── Episode assets ────────────────────────────────────────────────────────
// The five thumbnails an episode number needs: 16:9 longform, 1:1 podcast,
// and a 9:16 for each of the 3 shortforms. They're saved by episode NUMBER +
// slot (client asset kind 'thumb'), so they can go in before anything is cast
// or stitched. When a piece exists the server also writes the image to that
// piece's own field (longform cover / podcast art, shortform cover) — the same
// fields the stitcher, publishing and the podcast feed read — and a piece
// created later picks its thumbnail up automatically.
// Plus this episode's own montage images (client_assets kind 'montage').
const THUMB_SLOTS = [
  { key: 'lf', label: 'Longform', shape: '16:9', ratio: 16 / 9, w: 96, h: 54, tpl: 'template_16x9', minW: 1280, file: 'LF-16x9' },
  { key: 'pod', label: 'Podcast', shape: '1:1', ratio: 1, w: 54, h: 54, tpl: 'template_1x1', minW: 1400, file: 'POD-1x1' },
  { key: 'sf1', label: 'Shortform 1', short: 'SF1', shape: '9:16', ratio: 9 / 16, w: 36, h: 64, tpl: 'template_9x16', minW: 1080, file: 'SF1-9x16' },
  { key: 'sf2', label: 'Shortform 2', short: 'SF2', shape: '9:16', ratio: 9 / 16, w: 36, h: 64, tpl: 'template_9x16', minW: 1080, file: 'SF2-9x16' },
  { key: 'sf3', label: 'Shortform 3', short: 'SF3', shape: '9:16', ratio: 9 / 16, w: 36, h: 64, tpl: 'template_9x16', minW: 1080, file: 'SF3-9x16' },
];
const slotName = (s) => s.short || s.label;

// Which piece each slot lives on (if it exists yet). An untagged "SF:" = SF1.
function thumbTargets(items) {
  const lf = items.find((e) => pieceKind(e).order === 0) || null;
  const sf = (n) => items.find((e) => { const k = pieceKind(e); return k.order === 1 && (k.variant || 1) === n; }) || null;
  return { lf, pod: lf, sf1: sf(1), sf2: sf(2), sf3: sf(3) };
}
const pieceHasThumb = (key, piece) => !!piece && (key === 'pod' ? piece.hasPodcastImage : piece.hasCover);
const savedThumb = (assets, num, key) => (assets || []).find((a) => a.kind === 'thumb' && String(a.episode_number || '') === String(num) && a.slot === key) || null;
// Everything the UI needs to know about one slot.
function slotState(cid, items, assets, num, key) {
  const piece = thumbTargets(items)[key];
  const onPiece = pieceHasThumb(key, piece);
  const saved = savedThumb(assets, num, key);
  const url = onPiece ? (key === 'pod' ? ep.podcastImageUrl(cid, piece.id) : ep.coverUrl(cid, piece.id))
    : saved ? api.assetFileUrl(cid, saved.id) : null;
  const stage = !piece ? 'Not stitched yet' : (piece.hasVideo || piece.hasOutput) ? 'Stitched' : 'In the stitcher';
  return { piece, ready: !!url, url, stage };
}
const thumbCount = (cid, items, assets, num) => THUMB_SLOTS.filter((s) => slotState(cid, items, assets, num, s.key).ready).length;

// Read an image file's pixel size in the browser (no upload needed).
const imageSize = (file) => new Promise((resolve) => {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => { resolve({ w: img.naturalWidth, h: img.naturalHeight }); URL.revokeObjectURL(url); };
  img.onerror = () => { resolve(null); URL.revokeObjectURL(url); };
  img.src = url;
});
const shapeOf = ({ w, h }) => { const r = w / h; return r > 1.3 ? '16:9' : r > 0.8 ? '1:1' : '9:16'; };
// A filename like "E14_SF2.png" or "podcast.jpg" picks its slot directly.
const slotFromName = (name) => {
  const n = String(name || '').toLowerCase();
  const sf = n.match(/sf\s*[-_]?\s*([123])/); if (sf) return 'sf' + sf[1];
  if (/podcast|square|1x1/.test(n)) return 'pod';
  if (/\blf\b|longform|16x9|youtube/.test(n)) return 'lf';
  return null;
};

function EpisodeAssetsPanel({ cid, epNum, items, assets, onChanged }) {
  const [busy, setBusy] = useState('');
  const [msgs, setMsgs] = useState([]);     // [{ tone: 'ok'|'warn', text }]
  const [drag, setDrag] = useState(false);
  const [bust, setBust] = useState(Date.now());
  const [zoom, setZoom] = useState(null);
  const num = String(epNum);
  const st = (key) => slotState(cid, items, assets, num, key);
  const templateFor = (kind) => (assets || []).find((a) => a.kind === kind) || null;
  const montage = (assets || []).filter((a) => a.kind === 'montage' && String(a.episode_number || '') === num);

  // Size/shape check against the slot. Returns a warning string or ''.
  const checkFit = (slot, dims) => {
    if (!dims) return '';
    const off = Math.abs(dims.w / dims.h - slot.ratio) / slot.ratio;
    if (off > 0.03) return `${slotName(slot)}: image is ${dims.w}×${dims.h}, not ${slot.shape} — it will be cropped to fit.`;
    if (dims.w < slot.minW) return `${slotName(slot)}: only ${dims.w}px wide (aim for ${slot.minW}px or more).`;
    return '';
  };
  const finish = async (notes) => { setMsgs(notes); setBust(Date.now()); await onChanged(); };

  const uploadTo = async (key, file) => {
    if (!file) return;
    const slot = THUMB_SLOTS.find((s) => s.key === key);
    setBusy(key); const notes = [];
    try {
      const w = checkFit(slot, await imageSize(file)); if (w) notes.push({ tone: 'warn', text: w });
      await api.uploadThumb(cid, num, key, file);
      notes.push({ tone: 'ok', text: `${slotName(slot)} saved.` });
    } catch (ex) { notes.push({ tone: 'warn', text: `${slotName(slot)}: ${ex.message || 'upload failed'}` }); }
    setBusy(''); await finish(notes);
  };

  const clearSlot = async (key) => {
    const slot = THUMB_SLOTS.find((s) => s.key === key);
    if (!window.confirm(`Remove the E${num} ${slot.label} thumbnail? (The stitcher uses this same image.)`)) return;
    setBusy(key);
    try { await api.deleteThumb(cid, num, key); }
    catch (ex) { setMsgs([{ tone: 'warn', text: ex.message || 'Could not remove' }]); }
    setBusy(''); await finish([]);
  };

  // Drop many images: a filename tag (SF2, podcast…) wins; otherwise the
  // image's shape decides. Tall images fill the first NEEDED shortform slot.
  const dropAll = async (fileList) => {
    const files = Array.from(fileList || []).filter((f) => (f.type || '').startsWith('image/'));
    if (!files.length) return;
    setBusy('drop'); const notes = []; const taken = new Set(); const plan = [];
    const sfs = ['sf1', 'sf2', 'sf3'];
    for (const f of files) {
      const dims = await imageSize(f);
      let key = slotFromName(f.name);
      if (!key && dims) {
        const shape = shapeOf(dims);
        if (shape === '16:9') key = 'lf';
        else if (shape === '1:1') key = 'pod';
        else key = sfs.find((k) => !taken.has(k) && !st(k).ready) || sfs.find((k) => !taken.has(k)) || null;
      }
      if (!key || taken.has(key)) { notes.push({ tone: 'warn', text: `${f.name}: no open slot for it — drop it on a slot directly.` }); continue; }
      taken.add(key); plan.push({ key, f, dims });
    }
    for (const { key, f, dims } of plan) {
      const slot = THUMB_SLOTS.find((s) => s.key === key);
      try {
        const w = checkFit(slot, dims); if (w) notes.push({ tone: 'warn', text: w });
        await api.uploadThumb(cid, num, key, f);
        notes.push({ tone: 'ok', text: `${f.name} → ${slotName(slot)}` });
      } catch (ex) { notes.push({ tone: 'warn', text: `${f.name}: ${ex.message || 'upload failed'}` }); }
    }
    setBusy(''); await finish(notes);
  };

  const addMontage = async (fileList) => {
    const files = Array.from(fileList || []).filter((f) => (f.type || '').startsWith('image/'));
    if (!files.length) return;
    setBusy('montage'); const notes = [];
    for (const f of files) {
      try { await api.uploadAsset(cid, 'montage', f, { episode_number: num }); }
      catch (ex) { notes.push({ tone: 'warn', text: `${f.name}: ${ex.message || 'upload failed'}` }); }
    }
    setBusy(''); setMsgs(notes); await onChanged();
  };
  const removeMontage = async (a) => {
    if (!window.confirm(`Delete "${a.filename}" from this episode's montage images?`)) return;
    try { await api.deleteAsset(cid, a.id); await onChanged(); } catch (ex) { setMsgs([{ tone: 'warn', text: ex.message }]); }
  };

  const count = thumbCount(cid, items, assets, num);
  const needed = THUMB_SLOTS.filter((s) => !st(s.key).ready).map(slotName);
  const tplLink = (a) => a ? (a.link || api.assetFileUrl(cid, a.id)) : null;
  const chip = (ready) => ({ fontSize: 9.5, fontWeight: 700, padding: '0 5px', borderRadius: 4, whiteSpace: 'nowrap',
    color: ready ? 'var(--ok)' : 'var(--accent-2)', border: '1px solid ' + (ready ? 'var(--ok)' : 'var(--accent-2)') });

  return (
    <div className="card" style={{ padding: 10, border: '1px solid var(--border)', background: 'var(--surface)' }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
        <div style={{ fontWeight: 600, fontSize: 13 }}>E{num} thumbnails</div>
        <span className="badge" style={{ color: count === 5 ? 'var(--ok)' : 'var(--accent-2)', whiteSpace: 'nowrap' }}>{count} of 5 ready</span>
      </div>
      <div className="mono" style={{ fontSize: 10.5, color: needed.length ? 'var(--accent-2)' : 'var(--ok)', marginBottom: 8 }}>
        {needed.length ? 'Needed: ' + needed.join(', ') : '✓ All 5 thumbnails are in'}
      </div>
      <label
        onDragOver={(e) => { e.preventDefault(); if (!drag) setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); dropAll(e.dataTransfer.files); }}
        style={{ display: 'block', border: '1px dashed ' + (drag ? 'var(--accent-2)' : 'var(--border)'), borderRadius: 8, padding: 10, textAlign: 'center', cursor: busy ? 'wait' : 'pointer', marginBottom: 10 }}>
        <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
          <Icon name="upload" size={12} /> {busy === 'drop' ? 'Sorting and uploading…' : 'Drop all thumbnails here, or click'}
        </span>
        <input type="file" accept="image/*" multiple disabled={!!busy} onChange={(e) => { const f = e.target.files; dropAll(f); e.target.value = ''; }} style={{ display: 'none' }} />
        <div className="mono" style={{ fontSize: 10, color: 'var(--text-4)', marginTop: 2 }}>Sorted by shape. Put SF1 / SF2 / SF3 in a file name to pick the shortform. Works before anything is cast or stitched.</div>
      </label>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {THUMB_SLOTS.map((slot) => {
          const s = st(slot.key);
          const tpl = templateFor(slot.tpl);
          return (
            <div key={slot.key} className="row" style={{ gap: 10, alignItems: 'center', padding: 6, borderRadius: 6, background: 'var(--surface-2)' }}>
              <label title={s.ready ? 'Click to replace, or drop an image' : 'Click or drop an image'}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); e.stopPropagation(); uploadTo(slot.key, e.dataTransfer.files[0]); }}
                style={{ width: slot.w, height: slot.h, flex: 'none', borderRadius: 5, overflow: 'hidden', display: 'grid', placeItems: 'center', cursor: 'pointer', background: 'var(--surface)',
                  border: s.ready ? '1px solid var(--ok)' : '1px dashed var(--accent-2)' }}>
                {s.ready
                  ? <img src={s.url + '?b=' + bust} alt={slot.label} onClick={(e) => { e.preventDefault(); setZoom(s.url + '?b=' + bust); }} style={{ width: '100%', height: '100%', objectFit: 'cover', cursor: 'zoom-in' }} />
                  : <span className="mono" style={{ fontSize: 10, color: 'var(--text-4)' }}>{busy === slot.key ? '…' : <Icon name="plus" size={12} />}</span>}
                <input type="file" accept="image/*" disabled={!!busy} onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; uploadTo(slot.key, f); }} style={{ display: 'none' }} />
              </label>
              <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <div style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>{slot.label} <span className="mono" style={{ fontSize: 10, fontWeight: 400, color: 'var(--text-4)' }}>{slot.shape}</span></div>
                <div><span className="mono" style={chip(s.ready)}>{s.ready ? '✓ READY' : 'NEEDED'}</span></div>
                <div className="mono" style={{ fontSize: 10, color: 'var(--text-4)' }}>
                  {s.stage}{slot.short && <span title="Shortform thumbnails also go in that piece's Intro image (1s), so they're the first frame on YouTube Shorts"> · intro image</span>}
                  {tpl && <> · <a href={tplLink(tpl)} target="_blank" rel="noreferrer" {...(tpl.link ? {} : { download: tpl.filename })} style={{ color: 'var(--accent-2)' }}>template{tpl.link ? ' ↗' : ''}</a></>}
                </div>
              </div>
              {s.ready && <button className="icon-btn" title={`Remove the ${slot.label} thumbnail`} disabled={!!busy} onClick={() => clearSlot(slot.key)} style={{ flex: 'none' }}><Icon name="close" size={12} /></button>}
            </div>
          );
        })}
      </div>
      {!THUMB_SLOTS.some((s) => templateFor(s.tpl)) && (
        <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-4)', marginTop: 6 }}>Tip: add this show's templates in Brief → Assets → Thumbnail templates and they'll link from each slot.</div>
      )}

      <div style={{ borderTop: '1px solid var(--border)', marginTop: 10, paddingTop: 8 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontWeight: 600, fontSize: 12.5 }} title="Studio → Montage lists these first">Montage images <span className="mono" style={{ fontWeight: 400, color: 'var(--text-4)', fontSize: 11 }}>· {montage.length}</span></div>
          <label className="btn sm" style={{ cursor: busy ? 'not-allowed' : 'pointer' }}>
            <Icon name="plus" size={12} /> {busy === 'montage' ? 'Uploading…' : 'Add images'}
            <input type="file" accept="image/*" multiple disabled={!!busy} onChange={(e) => { const f = e.target.files; addMontage(f); e.target.value = ''; }} style={{ display: 'none' }} />
          </label>
        </div>
        <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); addMontage(e.dataTransfer.files); }}
          style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8, minHeight: 44 }}>
          {montage.length === 0 && <span className="mono" style={{ fontSize: 11, color: 'var(--text-4)', alignSelf: 'center' }}>Drop this episode's montage images here.</span>}
          {montage.map((a) => (
            <div key={a.id} style={{ position: 'relative', width: 64, height: 44, borderRadius: 4, overflow: 'hidden', border: '1px solid var(--border)' }} title={a.filename}>
              <img src={api.assetFileUrl(cid, a.id)} alt={a.filename} onClick={() => setZoom(api.assetFileUrl(cid, a.id))} style={{ width: '100%', height: '100%', objectFit: 'cover', cursor: 'zoom-in' }} />
              <button className="icon-btn" title="Delete" onClick={() => removeMontage(a)} style={{ position: 'absolute', top: 1, right: 1, width: 16, height: 16, padding: 0, background: 'rgba(0,0,0,0.6)' }}><Icon name="close" size={9} /></button>
            </div>
          ))}
        </div>
      </div>

      {msgs.length > 0 && (
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {msgs.map((m, i) => <div key={i} className="mono" style={{ fontSize: 11, color: m.tone === 'ok' ? 'var(--ok)' : 'var(--accent-2)' }}>{m.tone === 'ok' ? '✓ ' : '⚠ '}{m.text}</div>)}
        </div>
      )}
      {zoom && (
        <div onClick={() => setZoom(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', zIndex: 1000, display: 'grid', placeItems: 'center', padding: 16, cursor: 'zoom-out' }}>
          <img src={zoom} alt="full size" style={{ maxWidth: '92vw', maxHeight: '92vh', borderRadius: 10, border: '1px solid var(--border)' }} />
        </div>
      )}
    </div>
  );
}

// An episode number that has scripts but no pieces yet (nothing cast or
// stitched). Shown so its thumbnails and montage images can go in early.
function UpcomingEpCard({ cid, epNum, title, assets, open, onToggle, onChanged }) {
  const n = thumbCount(cid, [], assets, epNum);
  return (
    <div className="card" style={{ padding: 0, overflow: 'hidden', border: '1px dashed ' + (open ? 'var(--accent)' : 'var(--border)') }}>
      <div className="row" onClick={onToggle} style={{ gap: 10, alignItems: 'center', padding: 10, cursor: 'pointer', background: open ? 'var(--surface-2)' : 'var(--surface)' }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontWeight: 600, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <span className="mono" style={{ fontSize: 10, fontWeight: 700, color: 'var(--accent)', border: '1px solid var(--accent)', borderRadius: 4, padding: '0 5px', marginRight: 6 }}>E{epNum}</span>
            {title || 'Upcoming episode'}
          </div>
          <div className="mono" style={{ color: 'var(--text-4)', fontSize: 11, marginTop: 2 }}>
            Not cast or stitched yet<span style={{ color: n === 5 ? 'var(--ok)' : 'var(--accent-2)' }}> · thumbnails {n}/5</span>
          </div>
        </div>
        <Icon name="arrow-r" size={14} style={{ color: 'var(--text-4)', flex: 'none', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }} />
      </div>
      {open && (
        <div style={{ borderTop: '1px solid var(--border)', padding: 8 }}>
          <EpisodeAssetsPanel cid={cid} epNum={epNum} items={[]} assets={assets} onChanged={onChanged} />
        </div>
      )}
    </div>
  );
}

// One collapsible card per episode NUMBER: collapsed shows the number + title;
// open reveals every piece (longform, shortforms, TV/radio, blog) that shares
// that number. Pieces with no number each get their own single-piece card.
function EpGroupCard({ cid, group, open, onToggle, openId, setOpenId, onRemove, onArchive, onBundle, onChanged, assets }) {
  const { epNum, items } = group;
  const lead = items.find((e) => pieceKind(e).order === 0) || items[0]; // prefer longform for cover/title
  const title = baseSubject(lead);
  const anyOpenInside = items.some((e) => e.id === openId);
  // Sanity-check what the auto-archive feature would do to this group before
  // trusting it to run for real (Settings → the global on/off toggle).
  const checkAutoArchive = async () => {
    try {
      const p = await ep.autoArchivePreview(cid, lead.id);
      const lines = (p.scheduleRows || []).map((r) => `  ${r.channel} (ep ${r.episode_id}): ${r.status}`);
      window.alert(
        `E${p.epNum || '?'} — ${p.eligible ? 'ELIGIBLE — every scheduled channel is delivered.' : 'NOT eligible yet.'}\n\n` +
        `${p.episodes.length} episode piece(s), ${p.scripts.length} script(s) would be bundled.\n\n` +
        (lines.length ? `Schedule:\n${lines.join('\n')}` : 'No channels have been scheduled for this episode yet.')
      );
    } catch (e2) { window.alert('Could not check: ' + (e2.message || e2)); }
  };
  return (
    <div className="card" style={{ padding: 0, overflow: 'hidden', border: '1px solid ' + ((open || anyOpenInside) ? 'var(--accent)' : 'var(--border)') }}>
      <div className="row" onClick={onToggle}
        style={{ gap: 10, alignItems: 'center', padding: 10, cursor: 'pointer', background: open ? 'var(--surface-2)' : 'var(--surface)' }}>
        <div style={{ width: 44, height: 44, borderRadius: 6, background: 'var(--surface-2)', overflow: 'hidden', flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {lead.hasCover ? <img src={ep.coverUrl(cid, lead.id)} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <Icon name="play" size={16} style={{ color: 'var(--text-4)' }} />}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontWeight: 600, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {epNum ? <span className="mono" style={{ fontSize: 10, fontWeight: 700, color: 'var(--accent)', border: '1px solid var(--accent)', borderRadius: 4, padding: '0 5px', marginRight: 6 }}>E{epNum}</span> : null}
            {title}
          </div>
          <div className="mono" style={{ color: 'var(--text-4)', fontSize: 11, marginTop: 2 }}>
            {items.length} {items.length === 1 ? 'piece' : 'pieces'}{epNum ? '' : ' · no episode #'}
            {epNum ? (() => { const n = thumbCount(cid, items, assets, epNum); return <span style={{ color: n === 5 ? 'var(--ok)' : 'var(--accent-2)' }}> · thumbnails {n}/5</span>; })() : null}
          </div>
        </div>
        <Icon name="arrow-r" size={14} style={{ color: 'var(--text-4)', flex: 'none', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }} />
      </div>
      {open && (
        <div style={{ borderTop: '1px solid var(--border)', padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {epNum && (
            <div className="row" style={{ gap: 6 }}>
              {onBundle && (
                <button className="btn sm" onClick={() => onBundle(lead)}
                  title="Download a .zip of the whole episode number — all its videos, scripts, and thumbnail"><Icon name="download" size={12} /> Download bundle (E{epNum})</button>
              )}
              <button className="btn sm" onClick={checkAutoArchive}
                title="Preview whether this episode qualifies for auto-archive — no changes made">Check auto-archive</button>
            </div>
          )}
          {epNum && <EpisodeAssetsPanel cid={cid} epNum={epNum} items={items} assets={assets} onChanged={onChanged || (() => {})} />}
          {items.map((e) => (
            <PieceRow key={e.id} cid={cid} e={e} active={openId === e.id}
              onOpen={() => setOpenId(openId === e.id ? null : e.id)}
              onRemove={() => onRemove(e.id)} onArchive={() => onArchive(e)} />
          ))}
        </div>
      )}
    </div>
  );
}

// A single piece inside an open EpGroupCard: type badge + subject + status,
// with the per-piece action buttons (Open / Video / Audio / Archive / Delete).
function PieceRow({ cid, e, active, onOpen, onRemove, onArchive }) {
  const kind = pieceKind(e);
  return (
    <div className="card" style={{ padding: 8, border: '1px solid ' + (active ? 'var(--accent)' : 'var(--border)'), background: active ? 'var(--surface-2)' : 'var(--surface)' }}>
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        <span className="mono" style={{ fontSize: 10, fontWeight: 600, color: 'var(--text-2)', border: '1px solid var(--border)', borderRadius: 4, padding: '1px 5px', flex: 'none' }}>{e.output_format === 'static' ? 'Static post' : (kind.label || 'Piece')}</span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{baseSubject(e)}</div>
          <div className="mono" style={{ color: 'var(--text-4)', fontSize: 10.5 }}>
            {String(e.created_at || '').slice(0, 10)} · {e.status || 'draft'}{e.hasOutput ? ' · produced' : ''}
          </div>
          {(e.air_date || e.air_time) && (
            <div className="mono" style={{ color: 'var(--ok)', fontSize: 10.5, marginTop: 1 }}><Icon name="check" size={9} /> Aired {fmtAired(e.air_date, e.air_time)}</div>
          )}
        </div>
      </div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
        <button className="btn sm" onClick={onOpen}>{active ? 'Close' : 'Open'}</button>
        {e.hasOutput && <button className="btn sm" onClick={() => downloadWithPrompt(ep.videoFileUrl(cid, e.id), (e.title || 'episode').replace(/[^\w-]+/g, '_') + '.mp4')}><Icon name="download" size={12} /> Video</button>}
        {e.hasOutput && <button className="btn sm" onClick={() => downloadWithPrompt(ep.fileUrl(cid, e.id), (e.title || 'episode').replace(/[^\w-]+/g, '_') + '.mp3')}><Icon name="download" size={12} /> Audio</button>}
        {onArchive && <button className="btn sm" onClick={onArchive} title="Download a .zip backup (media + manifest), then delete"><Icon name="download" size={12} /> Archive</button>}
        <button className="btn sm" style={{ color: 'var(--accent)' }} onClick={onRemove}><Icon name="close" size={12} /> Delete</button>
      </div>
    </div>
  );
}

function EpisodesView({ activeClientId, episodeRequest, onEpisodeRequestConsumed, onBackToStudio }) {
  const cid = activeClientId;
  const [list, setList] = useState([]);
  const [schedule, setSchedule] = useState([]);
  const [showArchive, setShowArchive] = useState(false);
  const [archiveLog, setArchiveLog] = useState([]);
  const [showArchiveLog, setShowArchiveLog] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newKind, setNewKind] = useState('episode');   // 'episode' | 'static'
  const [newTopic, setNewTopic] = useState('');
  const [newJob, setNewJob] = useState('');
  const [newScriptId, setNewScriptId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [approvedScripts, setApprovedScripts] = useState([]);
  const [scriptEps, setScriptEps] = useState(() => new Map());
  useEffect(() => {
    if (activeClientId == null) { setApprovedScripts([]); return; }
    api.listScripts(activeClientId)
      .then((r) => {
        const rows = Array.isArray(r) ? r : (r && r.scripts ? r.scripts : []);
        const isApproved = (s) => s.status === 'approved' || (s.approval_status || '').startsWith('approved') || s.approval_status === 'in_production';
        // One approval covers the whole episode group (approved on the longform),
        // so shortforms / TV pieces sharing an approved episode number count too.
        const epKey = (v) => String(v == null ? '' : v).trim().replace(/^E/i, '');
        const approvedEps = new Set(rows.filter(isApproved).map((s) => epKey(s.episode_number)).filter(Boolean));
        setApprovedScripts(rows.filter((s) => s.status !== 'archived' && (isApproved(s) || approvedEps.has(epKey(s.episode_number)))));
        // Episode numbers that have scripts (any status but archived) — the
        // longform's title names the episode. Feeds the "Up next" cards.
        const eps = new Map();
        for (const s of rows) {
          const n = epKey(s.episode_number);
          if (!n || s.status === 'archived') continue;
          const t = (s.title && s.title.trim()) || (s.topic && s.topic.trim()) || '';
          if (!eps.has(n) || (s.channel === 'longform' && t)) eps.set(n, t || eps.get(n) || '');
        }
        setScriptEps(eps);
      })
      .catch(() => { setApprovedScripts([]); setScriptEps(new Map()); });
  }, [activeClientId]);

  // The picker offers only scripts still to produce: a script drops out once its
  // episode is stitched AND aired, or once that episode number has been archived
  // (archiving deletes the episode row, so the archive log is the record).
  const pickableScripts = React.useMemo(() => {
    const epKey = (v) => String(v == null ? '' : v).trim().replace(/^E/i, '');
    const archivedEps = new Set(archiveLog.map((a) => epKey(a.episode_number)).filter(Boolean));
    const doneScripts = new Set(list.filter((e) => e.script_id != null && (e.hasOutput || e.hasVideo) && e.air_date).map((e) => String(e.script_id)));
    // Ascending by episode #, then LF, SF1, SF2…, TV, Blog within an episode.
    const order = { longform: 0, shortform: 1, tvradio: 2, blog: 3 };
    const num = (s) => { const n = parseInt(epKey(s.episode_number), 10); return Number.isNaN(n) ? Infinity : n; };
    return approvedScripts
      .filter((s) => !doneScripts.has(String(s.id)) && !archivedEps.has(epKey(s.episode_number)))
      .sort((a, b) => (num(a) - num(b)) || ((order[a.channel] ?? 9) - (order[b.channel] ?? 9)) || ((a.variant || 1) - (b.variant || 1)) || (a.id - b.id));
  }, [approvedScripts, list, archiveLog]);

  const load = () => {
    if (cid == null) { setLoading(false); return Promise.resolve(); }
    setLoading(true); setErr('');
    return Promise.all([
      ep.list(cid).then((r) => setList(Array.isArray(r) ? r : (r.episodes || []))),
      sched.list(cid).then((r) => setSchedule(Array.isArray(r) ? r : (r.schedule || []))).catch(() => setSchedule([])),
    ])
      .catch((e) => setErr(e.message || 'Could not load episodes.')).finally(() => setLoading(false));
  };
  // Refresh the list without the loading state (keeps open cards open) —
  // used after a thumbnail upload from the Episode assets panel.
  const [assetsBump, setAssetsBump] = useState(0);
  // Client assets (thumbnails, templates, montage images) for the Episode
  // assets panels + thumbnail counts.
  const [clientAssets, setClientAssets] = useState([]);
  const loadAssets = () => (cid == null ? Promise.resolve() : api.listAssets(cid).then((r) => setClientAssets(Array.isArray(r) ? r : [])).catch(() => setClientAssets([])));
  useEffect(() => { setClientAssets([]); loadAssets(); }, [cid]);
  const reloadQuiet = () => (cid == null ? Promise.resolve() : (setAssetsBump((n) => n + 1), loadAssets(), ep.list(cid)).then((r) => setList(Array.isArray(r) ? r : (r.episodes || []))).catch(() => {}));
  const loadArchiveLog = () => {
    if (cid == null) { setArchiveLog([]); return; }
    ep.archiveLog(cid).then((r) => setArchiveLog(Array.isArray(r) ? r : (r.log || []))).catch(() => setArchiveLog([]));
  };
  useEffect(() => { setOpenId(null); load(); loadArchiveLog(); }, [cid]);

  // A "Create episode" click from the Recordings tab hands us a clip to preload
  // into a fresh episode's body slot (recording master or rendered avatar clip).
  useEffect(() => {
    if (!episodeRequest || cid == null) return;
    // Deep-open from the alerts inbox: just open an existing episode, don't create.
    if (episodeRequest.openId != null) {
      setOpenId(episodeRequest.openId);
      if (onEpisodeRequestConsumed) onEpisodeRequestConsumed();
      return;
    }
    let cancelled = false;
    (async () => {
      setErr('');
      try {
        const title = (episodeRequest.title || 'New episode').slice(0, 120);
        const e = await ep.create(cid, title, episodeRequest.topic || undefined, episodeRequest.jobNumber || undefined, episodeRequest.scriptId ?? null);
        if (episodeRequest.kind === 'video' && episodeRequest.videoUrl) {
          await ep.useVideo(cid, e.id, episodeRequest.slot || 'body', episodeRequest.videoUrl);
        } else if (episodeRequest.kind === 'recording' && episodeRequest.recordingId) {
          await ep.useRecording(cid, e.id, 'body', episodeRequest.recordingId, episodeRequest.token);
        }
        if (cancelled) return;
        await load();
        setOpenId(e.id);
      } catch (err) {
        if (!cancelled) setErr(err.message || 'Could not start an episode from that clip.');
      } finally {
        if (onEpisodeRequestConsumed) onEpisodeRequestConsumed();
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line
  }, [episodeRequest, cid]);

  const create = async () => {
    if (!newTitle.trim()) { setErr('Title needed'); return; }
    setCreating(true); setErr('');
    try { const e = await ep.create(cid, newTitle.trim(), newTopic.trim() || undefined, newJob.trim() || undefined, newScriptId, newKind === 'static' ? 'static' : undefined); setNewTitle(''); setNewTopic(''); setNewJob(''); setNewScriptId(null); setNewKind('episode'); await load(); setOpenId(e.id); }
    catch (e) { setErr(e.message || 'Could not create episode.'); } finally { setCreating(false); }
  };
  const remove = async (id) => {
    if (!window.confirm('Delete this episode and its files?')) return;
    try { await ep.del(cid, id); if (openId === id) setOpenId(null); await load(); }
    catch (e) { setErr(e.message || 'Could not delete.'); }
  };
  // Bundle = download a .zip of the WHOLE episode number: every episode that
  // shares it (longform + shortform videos), its thumbnail, and all scripts for
  // that number. Pure download, no deletion. Everything is same-origin.
  const downloadBundle = async (e) => {
    setErr('');
    const num = String(e.episode_number || '').trim().replace(/^E/i, '');
    if (!num) { setErr('This episode has no episode number to bundle by.'); return; }
    try {
      const eps = list.filter((x) => String(x.episode_number || '').trim().replace(/^E/i, '') === num);
      let scripts = [];
      try {
        const r = await api.listScripts(cid);
        const rows = Array.isArray(r) ? r : (r && r.scripts ? r.scripts : []);
        scripts = rows.filter((s) => String(s.episode_number || '').trim().replace(/^E/i, '') === num);
      } catch { /* scripts are best-effort */ }
      const files = [];
      for (const x of eps) {
        const base = (x.title || ('episode-' + x.id)).replace(/[^\w-]+/g, '_');
        if (x.hasVideo) files.push({ url: ep.videoFileUrl(cid, x.id), name: `${base}.mp4` });
        else if (x.hasOutput) files.push({ url: ep.fileUrl(cid, x.id), name: `${base}.mp3` });
      }
      // All five thumbnails, named by slot: E14-LF-16x9.jpg, E14-POD-1x1.jpg,
      // E14-SF2-9x16.jpg … (in a thumbnails/ folder).
      for (const sl of THUMB_SLOTS) {
        const t = slotState(cid, eps, clientAssets, num, sl.key);
        if (t.ready) files.push({ url: t.url, name: `thumbnails/E${num}-${sl.file}.jpg`, autoExt: true });
      }
      const texts = scripts.map((s) => ({
        name: `script-${(s.channel || 'script')}${s.variant ? '-v' + s.variant : ''}-${(s.title || s.topic || ('id' + s.id)).replace(/[^\w-]+/g, '_')}.txt`,
        content: s.body || '',
      }));
      const n = await buildArchiveZip({
        zipName: `episode-${num}-bundle.zip`,
        files, texts,
        manifest: { type: 'episode_bundle', episode_number: num, episodes: eps.map((x) => ({ id: x.id, title: x.title })), scripts: scripts.map((s) => ({ id: s.id, channel: s.channel, title: s.title })), at: new Date().toISOString() },
      });
      if (!n) setErr('Nothing to bundle yet for this episode number — no rendered videos or scripts found.');
    } catch (err) { setErr('Bundle failed: ' + (err.message || err)); }
  };

  // Archive = download a .zip (media + manifest) FIRST, then offer to delete.
  // Two steps so nothing is purged before the backup exists.
  const archive = async (e) => {
    setErr('');
    try {
      const n = await buildArchiveZip({
        zipName: `episode-${e.id}-${(e.title || 'episode').replace(/[^\w-]+/g, '_')}.zip`,
        files: [
          e.hasVideo && { url: ep.videoFileUrl(cid, e.id), name: 'video.mp4' },
          e.hasOutput && { url: ep.fileUrl(cid, e.id), name: 'audio.mp3' },
          e.hasCover && { url: ep.coverUrl(cid, e.id), name: 'cover.jpg' },
        ].filter(Boolean),
        manifest: { type: 'episode', ...e, archivedAt: new Date().toISOString() },
      });
      if (!window.confirm(`Archive .zip downloaded (${n} file${n === 1 ? '' : 's'} + manifest). Delete this episode and its files permanently now? Make sure the download finished first.`)) return;
      await ep.archive(cid, e.id); if (openId === e.id) setOpenId(null); await load(); loadArchiveLog();
    } catch (err) { setErr('Archive failed — nothing was deleted: ' + (err.message || err)); }
  };

  // Aired episodes move to the archive section on their own (the server decides,
  // see airedEpisodes). Nothing is deleted, and a later date brings one back.
  const { activeList, archivedGroups } = React.useMemo(() => {
    const groups = new Map();
    const active = [];
    const numOf = (e) => { const n = parseInt(String(e.episode_number || '').trim().replace(/^E/i, ''), 10); return Number.isNaN(n) ? -1 : n; };
    for (const e of list) {
      if (!e.aired) { active.push(e); continue; }
      const t = (e.topic && e.topic.trim()) || (e.title && e.title.trim()) || 'Untitled';
      const key = t.toLowerCase();
      if (!groups.has(key)) groups.set(key, { topic: t, items: [], num: -1 });
      const g = groups.get(key);
      g.items.push(e);
      g.num = Math.max(g.num, numOf(e));
    }
    active.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    return { activeList: active, archivedGroups: [...groups.values()].sort((a, b) => b.num - a.num) };
  }, [list]);

  // Group the active list by episode NUMBER so every piece that shares a number
  // (longform + shortforms + TV/radio + blog) collapses into one card. Pieces
  // with no number each stand alone.
  const epGroups = React.useMemo(() => {
    const map = new Map();
    const solo = [];
    for (const e of activeList) {
      const n = String(e.episode_number || '').trim().replace(/^E/i, '');
      if (!n) { solo.push({ key: 'solo-' + e.id, epNum: '', items: [e], recent: String(e.created_at || '') }); continue; }
      if (!map.has(n)) map.set(n, { key: 'ep-' + n, epNum: n, items: [], recent: '' });
      const g = map.get(n);
      g.items.push(e);
      if (String(e.created_at || '') > g.recent) g.recent = String(e.created_at || '');
    }
    const groups = [...map.values(), ...solo];
    for (const g of groups) g.items.sort((a, b) => (pieceKind(a).order - pieceKind(b).order) || (pieceKind(a).variant - pieceKind(b).variant));
    // Numbered episodes highest first; pieces with no number after them, newest first.
    const num = (g) => { const n = parseInt(g.epNum, 10); return Number.isNaN(n) ? -1 : n; };
    groups.sort((a, b) => (num(b) - num(a)) || (a.epNum ? 0 : String(b.recent).localeCompare(String(a.recent))));
    return groups;
  }, [activeList]);
  // "Up next": episode numbers with scripts but no pieces yet, newer than the
  // newest episode that has pieces — so thumbnails can go in before casting.
  const upcoming = React.useMemo(() => {
    const withPieces = new Set(list.map((e) => String(e.episode_number || '').trim().replace(/^E/i, '')).filter(Boolean));
    const maxPiece = Math.max(0, ...[...withPieces].map(Number).filter((n) => !Number.isNaN(n)));
    return [...scriptEps.entries()]
      .filter(([n]) => !withPieces.has(n) && Number(n) > maxPiece)
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .slice(0, 6)
      .map(([n, t]) => ({ key: 'up-' + n, epNum: n, title: t }));
  }, [list, scriptEps]);
  const [openGroups, setOpenGroups] = useState(() => new Set());
  const toggleGroup = (key) => setOpenGroups((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });

  if (cid == null) {
    return (
      <div className="v-pad">
        <div className="card card-pad" style={{ borderStyle: 'dashed' }}>
          <div className="label" style={{ marginBottom: 6 }}>EPISODES</div>
          <div className="mono" style={{ color: 'var(--text-3)' }}>Select a client first — episodes are produced per client.</div>
        </div>
      </div>
    );
  }

  return (
    <div className="fade-in rail-320" style={{ display: 'grid', gridTemplateColumns: '1fr 320px', height: '100%', minHeight: 0 }}>
      {/* —— center: new episode + open episode workspace —— */}
      <div style={{ overflow: 'auto', padding: 'var(--pad)' }}>
      {onBackToStudio && <button className="btn sm" style={{ marginBottom: 10 }} onClick={onBackToStudio}><Icon name="arrow-l" size={12} /> Studio</button>}
      <div className="card card-pad" style={{ marginBottom: 14 }}>
        <div className="label" style={{ marginBottom: 10 }}>NEW EPISODE OR STATIC POST</div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <select value={newKind} onChange={(e) => setNewKind(e.target.value)} style={{ ...inputStyle, maxWidth: 150 }} title="A static post is images + caption for socials (no video)">
            <option value="episode">Episode</option>
            <option value="static">Static post</option>
          </select>
          {pickableScripts.length > 0 && (
            <select value="" onChange={(e) => {
              const s = pickableScripts.find((x) => String(x.id) === e.target.value);
              if (!s) return;
              setNewTitle(scriptEpLabel(s));
              setNewTopic((s.topic && s.topic.trim()) || '');
              setNewJob(s.job_number || '');
              setNewScriptId(s.id);
              if (s.channel === 'static') setNewKind('static');
            }} style={{ ...inputStyle, maxWidth: 240 }}>
              <option value="">Approved scripts…</option>
              {pickableScripts.map((s) => (
                <option key={s.id} value={s.id}>{scriptEpLabel(s)}</option>
              ))}
            </select>
          )}
          <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder={newKind === 'static' ? 'Post title (internal)' : 'Episode title'} style={{ ...inputStyle, flex: 1, minWidth: 180 }} />
          <input value={newJob} onChange={(e) => setNewJob(e.target.value)} placeholder="Job #" style={{ ...inputStyle, maxWidth: 90 }} />
          <button className="btn primary" onClick={create} disabled={creating}><Icon name="plus" size={13} /> {creating ? 'Creating…' : newKind === 'static' ? 'Create static post' : 'Create episode'}</button>
        </div>
      </div>

      {err && <div className="mono" style={{ color: 'var(--accent)', marginBottom: 10 }}>{err}</div>}

      {openId != null ? (
        <EpisodeEditor cid={cid} epId={openId} onChange={load} assetsBump={assetsBump} scripts={approvedScripts} />
      ) : (
        <div className="card card-pad" style={{ borderStyle: 'dashed' }}>
          <div className="mono" style={{ color: 'var(--text-3)' }}>Select an episode from the list on the right to open it here — or create a new one above.</div>
        </div>
      )}
      </div>

      {/* —— right rail: episodes, most recent first —— */}
      <div className="rail-aside-320" style={{ borderLeft: '1px solid var(--border)', padding: 'var(--pad)', overflow: 'auto' }}>
        {!loading && upcoming.length > 0 && (
          <div style={{ marginBottom: 16 }}>
            <div className="label" style={{ marginBottom: 6 }}>UP NEXT · not cast yet</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {upcoming.map((u) => (
                <UpcomingEpCard key={u.key} cid={cid} epNum={u.epNum} title={u.title} assets={clientAssets}
                  open={openGroups.has(u.key)} onToggle={() => toggleGroup(u.key)} onChanged={reloadQuiet} />
              ))}
            </div>
          </div>
        )}
        <div className="label" style={{ marginBottom: 10 }}>EPISODES</div>
        {loading ? (
          <div className="mono" style={{ color: 'var(--text-3)' }}>Loading…</div>
        ) : list.length === 0 ? (
          <div className="mono" style={{ color: 'var(--text-3)' }}>No episodes yet.</div>
        ) : activeList.length === 0 ? (
          <div className="mono" style={{ color: 'var(--text-3)' }}>No active episodes — see Archive below.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {epGroups.map((g) => (
              <EpGroupCard key={g.key} cid={cid} group={g}
                open={openGroups.has(g.key)} onToggle={() => toggleGroup(g.key)}
                openId={openId} setOpenId={setOpenId}
                onRemove={remove} onArchive={archive} onBundle={downloadBundle} onChanged={reloadQuiet} assets={clientAssets} />
            ))}
          </div>
        )}

        {archivedGroups.length > 0 && (
          <div style={{ marginTop: 22 }}>
            <button className="btn sm" onClick={() => setShowArchive((v) => !v)} style={{ width: '100%', justifyContent: 'space-between' }}>
              <span>Archive / Past episodes ({archivedGroups.reduce((n, g) => n + g.items.length, 0)})</span>
              <Icon name="arrow-r" size={12} style={{ transform: showArchive ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }} />
            </button>
            {showArchive && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 10 }}>
                {archivedGroups.map((g) => (
                  <div key={g.topic.toLowerCase()}>
                    <div className="mono" style={{ color: 'var(--text-4)', fontSize: 11, marginBottom: 6, textTransform: 'uppercase' }}>{g.topic}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {g.items.map((e) => (
                        <EpRow key={e.id} cid={cid} e={e} active={openId === e.id}
                          onOpen={() => setOpenId(openId === e.id ? null : e.id)} onRemove={() => remove(e.id)} onArchive={() => archive(e)} onBundle={() => downloadBundle(e)} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {archiveLog.length > 0 && (
          <div style={{ marginTop: 22 }}>
            <button className="btn sm" onClick={() => setShowArchiveLog((v) => !v)} style={{ width: '100%', justifyContent: 'space-between' }}>
              <span>Archived episodes log ({archiveLog.length})</span>
              <Icon name="arrow-r" size={12} style={{ transform: showArchiveLog ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }} />
            </button>
            {showArchiveLog && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
                {archiveLog.map((a) => (
                  <div key={a.id} className="card" style={{ padding: 8, background: 'var(--surface)' }}>
                    <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>{a.episode_number ? `E${String(a.episode_number).replace(/^E/i, '')} - ` : ''}{a.title || '(untitled)'}</div>
                      {a.zip_path && (
                        <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                          <a className="btn sm" href={ep.archiveZipUrl(cid, a.id)}>Download .zip</a>
                          <button className="btn sm" style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}
                            title="Delete the zip from the server now. The log entry stays."
                            onClick={async () => {
                              if (!window.confirm('Delete this archive zip from the server? Download a copy first if you want to keep one. This can’t be undone.')) return;
                              try { await ep.deleteArchiveZip(cid, a.id); } catch (e) { window.alert('Could not delete: ' + e.message); }
                              loadArchiveLog();
                            }}>Delete zip</button>
                        </div>
                      )}
                    </div>
                    {a.zip_path && a.zip_expires_at && (
                      <div className="mono" style={{ color: 'var(--gold-2)', fontSize: 11, marginTop: 2 }}>
                        Zip kept on the server until {String(a.zip_expires_at).slice(0, 10)}, then deleted automatically — download a copy to keep it.
                      </div>
                    )}
                    {!a.zip_path && a.zip_deleted_at && (
                      <div className="mono" style={{ color: 'var(--text-4)', fontSize: 11, marginTop: 2 }}>Zip deleted from the server {String(a.zip_deleted_at).slice(0, 10)}</div>
                    )}
                    <div className="mono" style={{ color: 'var(--text-4)', fontSize: 11, marginTop: 2 }}>
                      {a.job_number ? `Job ${a.job_number} · ` : ''}archived {String(a.archived_at || '').slice(0, 10)}{a.archived_by ? ' by ' + a.archived_by : ''}
                    </div>
                    {(a.air_date || a.air_time) && <div className="mono" style={{ color: 'var(--text-3)', fontSize: 11 }}>Aired {fmtAired(a.air_date, a.air_time)}</div>}
                    {a.topic && <div className="mono" style={{ color: 'var(--text-4)', fontSize: 11 }}>{a.topic}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export { EpisodesView, scriptEpLabel };

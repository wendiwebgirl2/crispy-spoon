// Montage > Motion graphics: prompt -> editable storyboard -> finished video.
// The server does the work (voicecast src/routes/motion.js), so leaving this
// page loses nothing. Finished videos are saved to the client's Assets.
import React from 'react'
import { api } from './api.js'
import { Icon, uploadMany, fmtStamp } from './shared.jsx'

const fld = { height: 34, padding: '0 10px', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', background: 'var(--surface)', color: 'var(--text)', font: 'inherit', fontSize: 13, boxSizing: 'border-box' };
const area = { ...fld, height: 'auto', padding: '8px 10px', lineHeight: 1.5, width: '100%', resize: 'vertical' };
const small = { color: 'var(--text-4)', fontSize: 11 };
const Hint = ({ children, style }) => <div className="mono" style={{ ...small, ...style }}>{children}</div>;
const Field = ({ label, children, style }) => (
  <label style={{ display: 'block', ...style }}>
    <span className="mono" style={{ ...small, display: 'block', marginBottom: 4 }}>{label}</span>
    {children}
  </label>
);
const ErrorNote = ({ children }) => (children ? <div role="alert" style={{ fontSize: 13, color: 'var(--err)' }}>{children}</div> : null);
const Choice = ({ options, value, onChange, label }) => (
  <div className="row" role="group" aria-label={label} style={{ gap: 6, flexWrap: 'wrap' }}>
    {options.map(([v, text]) => (
      <button key={v} type="button" className="btn sm" aria-pressed={value === v} onClick={() => onChange(v)}
        style={{ background: value === v ? 'var(--surface-2)' : 'transparent', borderColor: value === v ? 'var(--accent)' : 'var(--border)' }}>{text}</button>
    ))}
  </div>
);

const SHAPES = [['16:9', 'Widescreen 16:9'], ['9:16', 'Vertical 9:16'], ['1:1', 'Square 1:1']];
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
const ACTIVE = ['writing', 'queued', 'preparing', 'rendering'];
const STATUS = {
  writing: ['Writing storyboard', 'training'], storyboard: ['Ready to edit', 'warn'], queued: ['Waiting', 'training'],
  preparing: ['Making video', 'training'], rendering: ['Making video', 'training'], done: ['Done', 'ok'], failed: ['Needs attention', 'err'],
};
const clock = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
const secs = (n) => String(Math.round(n * 10) / 10);

// What was being typed, per client, so switching to Slideshow and back keeps it.
const drafts = new Map();

export function MotionGraphics({ clientId }) {
  const [info, setInfo] = React.useState(null);
  const [jobs, setJobs] = React.useState([]);
  const [assets, setAssets] = React.useState([]);
  const [openId, setOpenId] = React.useState(null); // null = new video
  const [err, setErr] = React.useState('');

  const loadInfo = React.useCallback(() => api.motionInfo(clientId).then((r) => { setInfo(r); return r; }), [clientId]);
  const loadJobs = React.useCallback(() => api.motionJobs(clientId).then(setJobs), [clientId]);
  const loadAssets = React.useCallback(() => api.listAssets(clientId).then((r) => setAssets(Array.isArray(r) ? r : [])), [clientId]);
  React.useEffect(() => { Promise.all([loadInfo(), loadJobs(), loadAssets()]).catch((e) => setErr(e.message)); }, [loadInfo, loadJobs, loadAssets]);

  const busy = jobs.some((j) => ACTIVE.includes(j.status));
  React.useEffect(() => {
    if (!busy) return undefined;
    const t = setInterval(() => loadJobs().catch(() => { /* the next check may work */ }), 3000);
    return () => clearInterval(t);
  }, [busy, loadJobs]);

  const put = (job) => setJobs((all) => (all.some((j) => j.id === job.id) ? all.map((j) => (j.id === job.id ? job : j)) : [job, ...all]));
  const open = jobs.find((j) => j.id === openId) || null;

  if (!info) return <div style={{ marginTop: 20 }}>{err ? <ErrorNote>{err}</ErrorNote> : <Hint>Loading…</Hint>}</div>;
  if (info.provider === 'off') return <div className="card card-pad" style={{ marginTop: 20, fontSize: 14 }}>Motion graphics is not switched on yet. Slideshow works as usual.</div>;

  return (
    <div style={{ marginTop: 20 }}>
      {info.provider === 'mock' && <div className="card card-pad" style={{ marginBottom: 16, fontSize: 13 }}><b>Practice mode.</b> Storyboards and videos here are placeholders. No AI is used and nothing is charged.</div>}
      <div className="rail-320" style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 320px', gap: 'var(--gap)', alignItems: 'start' }}>
        {open
          ? <Job key={open.id} job={open} info={info} assets={assets} clientId={clientId} onChange={put}
              onCopy={(j) => { put(j); setOpenId(j.id); }} onAssets={loadAssets}
              onRemoved={() => { setJobs((all) => all.filter((j) => j.id !== open.id)); setOpenId(null); }} />
          : <Composer clientId={clientId} info={info} assets={assets} reloadInfo={loadInfo} reloadAssets={loadAssets} onCreated={(j) => { put(j); setOpenId(j.id); }} />}
        <div className="card card-pad">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
            <div className="label">VIDEOS</div>
            {open && <button className="btn sm" onClick={() => setOpenId(null)}><Icon name="plus" size={12} /> New video</button>}
          </div>
          {jobs.length === 0 && <Hint>Nothing here yet. Your storyboards and videos will be listed here.</Hint>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {jobs.map((j) => (
              <button key={j.id} className="card" aria-current={j.id === openId} onClick={() => setOpenId(j.id)}
                style={{ padding: 10, textAlign: 'left', cursor: 'pointer', color: 'inherit', font: 'inherit', borderColor: j.id === openId ? 'var(--accent)' : undefined }}>
                <div style={{ fontSize: 13, overflowWrap: 'anywhere' }}>{j.title}</div>
                <div className="row" style={{ gap: 6, marginTop: 6, justifyContent: 'space-between' }}>
                  <span className={`badge ${STATUS[j.status][1]}`}>{STATUS[j.status][0]}</span>
                  <Hint>{j.aspect} · {secs(j.seconds)}s</Hint>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---- New video ---------------------------------------------------------------
function Composer({ clientId, info, assets, reloadInfo, reloadAssets, onCreated }) {
  const first = info.templates[0];
  const [f, setF] = React.useState(() => drafts.get(clientId) || {
    templateId: first.id, prompt: first.prompt, aspect: first.aspect, seconds: first.seconds,
    model: info.models[0].id, logoAssetId: undefined, imageAssetIds: [], musicMode: 'none', musicAssetId: '', musicPrompt: '',
  });
  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  React.useEffect(() => { drafts.set(clientId, f); }, [clientId, f]);
  const [busy, setBusy] = React.useState('');
  const [err, setErr] = React.useState('');
  const [naming, setNaming] = React.useState(null);

  const t = info.templates.find((x) => x.id === f.templateId) || null;
  const edited = !!t && (f.prompt.trim() !== t.prompt || f.aspect !== t.aspect || Number(f.seconds) !== t.seconds);
  const images = usableImages(assets);
  const logos = images.filter((a) => a.kind === 'logo');
  // Until someone chooses, the newest logo on file is used.
  const logoId = f.logoAssetId === undefined ? (logos[0]?.id ?? null) : f.logoAssetId;
  const tracks = assets.filter((a) => a.hasFile && ((a.mime || '').startsWith('audio/') || a.kind === 'music'));
  const picked = f.imageAssetIds.filter((id) => images.some((a) => a.id === id));

  const run = async (what, fn) => { setBusy(what); setErr(''); try { await fn(); } catch (e) { setErr(e.message); } finally { setBusy(''); } };
  const pickTemplate = (x) => {
    if (edited && !window.confirm(`Replace your prompt with "${x.name}"? Your changes are not saved as a template.`)) return;
    set({ templateId: x.id, prompt: x.prompt, aspect: x.aspect, seconds: x.seconds }); setNaming(null);
  };
  const body = { prompt: f.prompt, aspect: f.aspect, seconds: Number(f.seconds) };
  const saveNew = () => run('template', async () => { const x = await api.motionSaveTemplate(clientId, { ...body, name: naming }); await reloadInfo(); set({ templateId: x.id, prompt: x.prompt }); setNaming(null); });
  const saveOver = () => run('template', async () => { const x = await api.motionUpdateTemplate(clientId, t.id, { ...body, name: t.name }); await reloadInfo(); set({ prompt: x.prompt }); });
  const reset = () => run('template', async () => {
    if (t.changed && !window.confirm(`Go back to the original "${t.name}" prompt for everyone?`)) return;
    const x = t.changed ? await api.motionResetTemplate(clientId, t.id) : t;
    if (t.changed) await reloadInfo();
    set({ prompt: x.prompt });
  });
  const removeTemplate = () => run('template', async () => {
    if (!window.confirm(`Delete the template "${t.name}" for everyone?`)) return;
    await api.motionDeleteTemplate(clientId, t.id); await reloadInfo();
    set({ templateId: first.id, prompt: first.prompt, aspect: first.aspect, seconds: first.seconds });
  });
  const create = () => run('create', async () => {
    onCreated(await api.motionCreate(clientId, { ...body, model: f.model, logoAssetId: logoId, imageAssetIds: picked, musicMode: f.musicMode, musicAssetId: f.musicAssetId, musicPrompt: f.musicPrompt }));
  });
  const hasBlank = /\[(CLIENT|BRAND OR PRODUCT)\]/i.exec(f.prompt);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card card-pad">
        <div className="label" style={{ marginBottom: 10 }}>PROMPT</div>
        <Choice label="Template" value={f.templateId} options={info.templates.map((x) => [x.id, x.name])} onChange={(id) => pickTemplate(info.templates.find((x) => x.id === id))} />
        <textarea aria-label="Prompt" value={f.prompt} onChange={(e) => set({ prompt: e.target.value })} style={{ ...area, minHeight: 220, marginTop: 10 }} />
        {hasBlank && <Hint style={{ marginTop: 6 }}>{hasBlank[0]} becomes "{info.client}" when the storyboard is written.</Hint>}
        <div className="row" style={{ gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
          {naming === null
            ? <button className="btn sm" disabled={!f.prompt.trim() || !!busy} onClick={() => setNaming('')}>Save as my template</button>
            : (
              <>
                <input autoFocus aria-label="Template name" value={naming} onChange={(e) => setNaming(e.target.value)} placeholder="Template name" onKeyDown={(e) => { if (e.key === 'Enter' && naming.trim()) saveNew(); }} style={{ ...fld, height: 28 }} />
                <button className="btn primary sm" disabled={!naming.trim() || !!busy} onClick={saveNew}>Save</button>
                <button className="btn sm" onClick={() => setNaming(null)}>Cancel</button>
              </>
            )}
          {naming === null && edited && <button className="btn sm" disabled={!!busy || !f.prompt.trim()} onClick={saveOver}>Update "{t.name}"</button>}
          {naming === null && t?.builtin && (t.changed || f.prompt.trim() !== t.prompt) && <button className="btn sm" disabled={!!busy} onClick={reset}>Reset to original</button>}
          {naming === null && t && !t.builtin && <button className="btn sm" disabled={!!busy} onClick={removeTemplate}>Delete template</button>}
        </div>
      </div>

      <div className="card card-pad">
        <div className="label" style={{ marginBottom: 10 }}>SHAPE AND LENGTH</div>
        <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
          <Choice label="Shape" value={f.aspect} options={SHAPES} onChange={(aspect) => set({ aspect })} />
          <label className="row" style={{ gap: 6, fontSize: 13 }}>
            <input type="number" aria-label="Length in seconds" min={info.limits.minSeconds} max={info.limits.maxSeconds} value={f.seconds} onChange={(e) => set({ seconds: e.target.value })} style={{ ...fld, width: 70 }} /> seconds
          </label>
        </div>
        <Hint style={{ marginTop: 6 }}>These win over any shape or length written in the prompt.</Hint>
      </div>

      <ImagePicker clientId={clientId} assets={assets} reloadAssets={reloadAssets} max={info.limits.maxImages} logoId={logoId} picked={picked}
        onChange={(patch) => set(patch)} />

      <div className="card card-pad"><MusicPicker value={f} onChange={set} tracks={tracks} /></div>

      <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'flex-start' }}>
        <ErrorNote>{err}</ErrorNote>
        <button className="btn primary" disabled={!!busy || !f.prompt.trim()} onClick={create}><Icon name="sparkle" size={14} /> {busy === 'create' ? 'Starting…' : 'Write storyboard'}</button>
        <Hint>You get a storyboard to edit first. No video is made until you approve it.</Hint>
      </div>
    </div>
  );
}

const usableImages = (assets) => assets.filter((a) => a.hasFile && IMAGE_TYPES.includes(a.mime) && !/^template_/.test(a.kind) && a.kind !== 'thumb');

// Logo and photos from the client's Assets. onChange gets { logoAssetId } or { imageAssetIds }.
function ImagePicker({ clientId, assets, reloadAssets, max, logoId, picked, onChange }) {
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  const images = usableImages(assets);
  const logos = images.filter((a) => a.kind === 'logo');
  const upload = async (e) => {
    const files = Array.from(e.target.files || []); e.target.value = '';
    if (!files.length) return;
    setBusy(true); setErr('');
    try {
      const good = files.filter((x) => IMAGE_TYPES.includes(x.type));
      const { ok, failed } = await uploadMany(good, (x) => api.uploadAsset(clientId, 'background', x), () => {});
      await reloadAssets();
      if (ok.length) onChange({ imageAssetIds: [...picked, ...ok.map(({ result }) => result.id)].slice(0, max) });
      const notes = [...failed.map((x) => `${x.name}: ${x.error}`), ...(good.length < files.length ? ['Only PNG, JPG, WebP and SVG images can be used.'] : []), ...(picked.length + ok.length > max ? [`Up to ${max} images can be chosen; the rest are in Assets.`] : [])];
      setErr(notes.join(' '));
    } catch (ex) { setErr(ex.message); } finally { setBusy(false); }
  };
  const toggle = (id) => {
    if (!picked.includes(id) && picked.length >= max) { setErr(`Choose up to ${max} images.`); return; }
    setErr(''); onChange({ imageAssetIds: picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id] });
  };
  return (
    <div className="card card-pad">
      <div className="row" style={{ justifyContent: 'space-between', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <div className="label">LOGO AND IMAGES &middot; {picked.length} chosen</div>
        <label className="btn sm" style={{ cursor: 'pointer' }}>
          <Icon name="upload" size={13} /> {busy ? 'Uploading…' : 'Upload images'}
          <input type="file" accept={IMAGE_TYPES.join(',')} multiple disabled={busy} onChange={upload} style={{ display: 'none' }} />
        </label>
      </div>
      <Field label="LOGO" style={{ marginBottom: 12 }}>
        <select value={logoId ?? ''} onChange={(e) => onChange({ logoAssetId: e.target.value ? Number(e.target.value) : null })} style={{ ...fld, width: '100%', maxWidth: 360 }}>
          <option value="">No logo (use the client's name)</option>
          {[...logos, ...images.filter((a) => a.kind !== 'logo')].map((a) => <option key={a.id} value={a.id}>{a.filename}</option>)}
        </select>
      </Field>
      {images.length === 0 ? <Hint>No images on file. Without any, the video uses shapes and type.</Hint> : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: 10, maxHeight: 340, overflow: 'auto', padding: 2 }}>
          {images.filter((a) => a.id !== logoId).map((a) => {
            const on = picked.includes(a.id);
            return (
              <button key={a.id} className="card" aria-pressed={on} onClick={() => toggle(a.id)} title={a.filename}
                style={{ padding: 6, cursor: 'pointer', color: 'inherit', borderColor: on ? 'var(--accent)' : undefined, boxShadow: on ? '0 0 0 1px var(--accent)' : undefined }}>
                <div style={{ height: 60, borderRadius: 6, overflow: 'hidden', background: 'var(--surface-2)', position: 'relative' }}>
                  <img src={api.assetFileUrl(clientId, a.id)} alt="" loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  <input type="checkbox" readOnly checked={on} tabIndex={-1} aria-hidden="true" style={{ position: 'absolute', top: 3, left: 3, margin: 0, pointerEvents: 'none' }} />
                </div>
                <div className="mono" style={{ fontSize: 10, lineHeight: 1.3, marginTop: 4, overflowWrap: 'anywhere' }}>{a.filename}</div>
              </button>
            );
          })}
        </div>
      )}
      <ErrorNote>{err}</ErrorNote>
    </div>
  );
}

function MusicPicker({ value, onChange, tracks }) {
  return (
    <>
      <div className="label" style={{ marginBottom: 10 }}>MUSIC</div>
      <Choice label="Music" value={value.musicMode} options={[['none', 'No music'], ['asset', 'From Assets'], ['generate', 'Create a track']]} onChange={(musicMode) => onChange({ musicMode, musicAssetId: value.musicAssetId || tracks[0]?.id || '' })} />
      {value.musicMode === 'asset' && (tracks.length
        ? <select aria-label="Music track" value={value.musicAssetId || ''} onChange={(e) => onChange({ musicAssetId: Number(e.target.value) })} style={{ ...fld, width: '100%', maxWidth: 360, marginTop: 10 }}>{tracks.map((a) => <option key={a.id} value={a.id}>{a.filename}</option>)}</select>
        : <Hint style={{ marginTop: 10 }}>No music in Assets yet. Add a track there, or create one.</Hint>)}
      {value.musicMode === 'generate' && (
        <>
          <textarea aria-label="Describe the music" value={value.musicPrompt || ''} onChange={(e) => onChange({ musicPrompt: e.target.value })} placeholder="e.g. warm acoustic guitar with steady drums, building to a confident finish" style={{ ...area, minHeight: 60, marginTop: 10 }} />
          <Hint style={{ marginTop: 6 }}>Describe the style and mood. ElevenLabs refuses real artist or song names.</Hint>
        </>
      )}
    </>
  );
}

// ---- One video -----------------------------------------------------------------
function Job(props) {
  const { job, clientId, info, onChange, onCopy, onRemoved, onAssets } = props;
  const [err, setErr] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const act = async (fn) => { setBusy(true); setErr(''); try { await fn(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const remove = () => {
    const what = job.status === 'done' ? `Remove "${job.title}" from this list? The finished video stays in Assets.` : `Delete the storyboard "${job.title}"?`;
    if (window.confirm(what)) act(async () => { await api.motionDelete(clientId, job.id); onRemoved(); });
  };
  React.useEffect(() => { if (job.status === 'done') onAssets(); }, [job.status, onAssets]);
  const editing = job.status === 'storyboard' || (job.status === 'failed' && job.failedStep === 'video');

  if (editing) return <Editor {...props} remove={remove} removeError={err} />;
  return (
    <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 14, alignItems: 'flex-start' }}>
      <h2 style={{ margin: 0, fontSize: 20, fontWeight: 500, overflowWrap: 'anywhere' }}>{job.title}</h2>
      {ACTIVE.includes(job.status) && <Progress job={job} />}
      {job.status === 'failed' && <ErrorNote>The storyboard could not be written. {job.error}</ErrorNote>}
      {job.status === 'done' && (job.assetId
        ? <>
            <video controls src={api.assetFileUrl(clientId, job.assetId)} style={{ width: '100%', maxHeight: '70vh', borderRadius: 8, background: '#000' }} />
            <Hint>Saved to Assets. You can add it to an episode from the Episodes tab.</Hint>
          </>
        : <div style={{ fontSize: 13 }}>This video was deleted from Assets. The storyboard is still here.</div>)}
      <ErrorNote>{err}</ErrorNote>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {job.status === 'done' && job.assetId && <a className="btn sm primary" href={api.assetFileUrl(clientId, job.assetId)} download={`${job.title}.mp4`}><Icon name="download" size={13} /> Download</a>}
        {job.status === 'done' && <button className="btn sm" disabled={busy} onClick={() => act(async () => onCopy(await api.motionCopy(clientId, job.id)))}>Edit and make again</button>}
        {job.status === 'failed' && <button className="btn sm primary" disabled={busy} onClick={() => act(async () => onChange(await api.motionRewrite(clientId, job.id)))}>Try again</button>}
        {['queued', 'preparing', 'rendering'].includes(job.status) && <button className="btn sm" disabled={busy} onClick={() => { if (window.confirm('Stop making this video? AI use so far is still charged.')) act(async () => onChange(await api.motionCancel(clientId, job.id))); }}>{busy ? 'Stopping…' : 'Stop'}</button>}
        {['done', 'failed'].includes(job.status) && <button className="btn sm" disabled={busy} onClick={remove}>Remove</button>}
      </div>
      {job.status === 'done' && <Hint>{info.models.find((m) => m.id === job.model)?.name}{job.costUsd > 0 ? ` · cost $${job.costUsd.toFixed(2)}` : ''}{job.finishedAt ? ` · ${fmtStamp(job.finishedAt)}` : ''}</Hint>}
    </div>
  );
}

const STEPS = [['starting', 'Getting ready'], ['designing', 'Designing the animation'], ['checking', 'Checking the design'], ['rendering', 'Rendering the video'], ['saving', 'Saving to Assets']];
function Progress({ job }) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  if (job.status === 'writing') return <div role="status" style={{ fontSize: 14 }}>Writing the storyboard. You can leave this page and come back.</div>;
  if (job.status === 'queued') return <div role="status" style={{ fontSize: 14 }}>{job.ahead ? `Waiting for ${job.ahead} other video${job.ahead === 1 ? '' : 's'} to finish. Videos are made one at a time.` : 'Starting…'}</div>;
  const at = Math.max(0, STEPS.findIndex(([k]) => k === job.phase));
  return (
    <div role="status">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {STEPS.map(([k, text], i) => (
          <div key={k} className="row" style={{ gap: 8, fontSize: 14, color: i > at ? 'var(--text-4)' : 'var(--text)', fontWeight: i === at ? 600 : 400 }}>
            <span style={{ width: 16, display: 'inline-grid', placeItems: 'center' }}>{i < at ? <Icon name="check" size={13} /> : <span style={{ width: 7, height: 7, borderRadius: '50%', background: i === at ? 'var(--accent)' : 'var(--border-strong)' }} />}</span>{text}
          </div>
        ))}
      </div>
      <Hint style={{ marginTop: 12 }}>{job.startedAt ? `${clock(Math.max(0, now - Date.parse(job.startedAt)) / 1000)} so far. ` : ''}You can leave this page; the video will be saved to Assets.</Hint>
    </div>
  );
}

// ---- Storyboard editor -----------------------------------------------------------
let nextKey = 1;
const withKeys = (sb) => ({ ...sb, shots: sb.shots.map((s) => ({ ...s, key: nextKey++ })) });

function Editor({ job, clientId, info, assets, onAssets, onChange, remove, removeError }) {
  const [title, setTitle] = React.useState(job.title);
  const [sb, setSb] = React.useState(() => withKeys(job.storyboard));
  const [model, setModel] = React.useState(job.model);
  const [music, setMusic] = React.useState({ musicMode: job.musicMode, musicAssetId: job.musicAssetId, musicPrompt: job.musicPrompt });
  const [files, setFiles] = React.useState({}); // only what has been changed here
  const [saved, setSaved] = React.useState('');
  const [err, setErr] = React.useState('');
  const [checked, setChecked] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const tracks = assets.filter((a) => a.hasFile && ((a.mime || '').startsWith('audio/') || a.kind === 'music'));

  const payload = () => ({
    title, model, ...files, storyboard: { idea: sb.idea, feel: sb.feel, shots: sb.shots.map(({ seconds, picture, words, sound }) => ({ seconds: Number(seconds), picture, words, sound })) },
    // Half-finished music choices wait until they are complete.
    ...(music.musicMode === 'none' || (music.musicMode === 'asset' ? music.musicAssetId : (music.musicPrompt || '').trim()) ? music : {}),
  });

  // Saved shortly after each change, and straight away when leaving the page.
  const latest = React.useRef(null);
  const timer = React.useRef(null);
  React.useEffect(() => { latest.current = payload(); });
  const save = async () => {
    clearTimeout(timer.current); timer.current = null;
    const sent = latest.current;
    try {
      const j = await api.motionSave(clientId, job.id, sent);
      setSaved('Saved'); setErr('');
      // Only the fact-check comes back into the page, and only for lines not edited since.
      setSb((x) => ({ ...x, shots: x.shots.map((s, i) => { const r = j.storyboard.shots[i]; return r && r.words === s.words.trim() ? { ...s, check: r.check, quote: r.quote } : s; }) }));
      return j;
    } catch (e) { setSaved('Not saved'); setErr(e.message); return null; }
  };
  const saveRef = React.useRef(save);
  React.useEffect(() => { saveRef.current = save; });
  const touch = () => { setSaved('Saving…'); clearTimeout(timer.current); timer.current = setTimeout(() => saveRef.current(), 800); };
  React.useEffect(() => () => {
    if (timer.current) { clearTimeout(timer.current); api.motionSave(clientId, job.id, latest.current).then(onChange).catch(() => { /* nothing left on screen to tell */ }); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (patch) => { setSb((x) => ({ ...x, ...patch })); touch(); };
  const shots = sb.shots;
  const setShot = (i, patch) => edit({ shots: shots.map((s, k) => (k === i ? { ...s, ...patch, ...('words' in patch ? { check: 'changed' } : {}) } : s)) });
  const move = (i, d) => { const n = [...shots]; [n[i], n[i + d]] = [n[i + d], n[i]]; edit({ shots: n }); };
  const total = shots.reduce((t, s) => t + (Number(s.seconds) || 0), 0);
  const unsure = shots.filter((s) => s.words.trim() && (s.check === 'unverified' || s.check === 'changed')).length;
  const badLength = total < info.limits.minSeconds - 0.001 || total > info.limits.maxSeconds + 0.001;
  const choice = info.models.find((m) => m.id === model) || info.models[0];

  const approve = async () => {
    clearTimeout(timer.current); timer.current = null;
    setSending(true); setErr('');
    try { onChange(await api.motionApprove(clientId, job.id, { ...payload(), wordsChecked: checked })); }
    catch (e) { setErr(e.message); setSending(false); }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {job.status === 'failed'
        ? <div className="card card-pad" role="alert" style={{ fontSize: 13, borderColor: 'var(--err)', overflowWrap: 'anywhere' }}><b>The video could not be made.</b> {job.error}<div style={{ marginTop: 6 }}>{job.designSaved ? 'The finished design was kept. If you change nothing and make the video again, only the rendering is repeated.' : 'Your storyboard was kept. You can change it or try again.'}</div></div>
        : job.error && <div className="card card-pad" style={{ fontSize: 13 }}>{job.error}</div>}

      <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}><div className="label">STORYBOARD</div><Hint><span role="status">{saved}</span></Hint></div>
        <Field label="TITLE"><input value={title} maxLength={120} onChange={(e) => { setTitle(e.target.value); touch(); }} style={{ ...fld, width: '100%' }} /></Field>
        <Field label="THE ONE IDEA"><textarea value={sb.idea} onChange={(e) => edit({ idea: e.target.value })} style={{ ...area, minHeight: 72 }} /></Field>
        <Field label="FEEL"><textarea value={sb.feel} onChange={(e) => edit({ feel: e.target.value })} style={{ ...area, minHeight: 44 }} /></Field>
      </div>

      {shots.map((s, i) => {
        const from = shots.slice(0, i).reduce((t, x) => t + (Number(x.seconds) || 0), 0);
        return (
          <div key={s.key} className="card card-pad">
            <div className="row" style={{ justifyContent: 'space-between', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
              <div className="row" style={{ gap: 10 }}>
                <span style={{ fontWeight: 600, fontSize: 14 }}>Shot {i + 1}</span>
                <Hint>{secs(from)}–{secs(from + (Number(s.seconds) || 0))}s</Hint>
                <label className="row" style={{ gap: 6, fontSize: 13 }}><input type="number" aria-label={`Shot ${i + 1} seconds`} min="0.5" max="30" step="0.5" value={s.seconds} onChange={(e) => setShot(i, { seconds: e.target.value })} style={{ ...fld, height: 28, width: 64 }} /> sec</label>
              </div>
              <div className="row" style={{ gap: 4 }}>
                <button className="btn sm" aria-label={`Move shot ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>Up</button>
                <button className="btn sm" aria-label={`Move shot ${i + 1} down`} disabled={i === shots.length - 1} onClick={() => move(i, 1)}>Down</button>
                <button className="btn sm" aria-label={`Remove shot ${i + 1}`} disabled={shots.length === 1} onClick={() => edit({ shots: shots.filter((_, k) => k !== i) })}>Remove</button>
              </div>
            </div>
            <Field label="WORDS ON SCREEN"><input value={s.words} maxLength={160} placeholder="None" onChange={(e) => setShot(i, { words: e.target.value })} style={{ ...fld, width: '100%', fontSize: 15 }} /></Field>
            <WordsCheck shot={s} />
            <Field label="PICTURE" style={{ marginTop: 10 }}><textarea value={s.picture} onChange={(e) => setShot(i, { picture: e.target.value })} style={{ ...area, minHeight: 72 }} /></Field>
            <Field label="SOUND" style={{ marginTop: 10 }}><input value={s.sound} onChange={(e) => setShot(i, { sound: e.target.value })} style={{ ...fld, width: '100%' }} /></Field>
          </div>
        );
      })}
      <button className="btn" style={{ alignSelf: 'flex-start' }} disabled={shots.length >= 20} onClick={() => setSb((x) => ({ ...x, shots: [...x.shots, { key: nextKey++, seconds: 3, picture: '', words: '', sound: '', check: '' }] }))}><Icon name="plus" size={13} /> Add shot</button>

      <ImagePicker clientId={clientId} assets={assets} reloadAssets={onAssets} max={info.limits.maxImages}
        logoId={'logoAssetId' in files ? files.logoAssetId : job.logoAssetId}
        picked={(files.imageAssetIds || job.imageAssetIds).filter((id) => assets.some((a) => a.id === id))}
        onChange={(p) => { setFiles((x) => ({ ...x, ...p })); touch(); }} />
      <Hint>If you swap an image, change its file name in the shot's picture box too.</Hint>

      <div className="card card-pad"><MusicPicker value={music} onChange={(p) => { setMusic((m) => ({ ...m, ...p })); touch(); }} tracks={tracks} /></div>

      <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'flex-start' }}>
        <div className="label">MAKE THE VIDEO</div>
        <Choice label="Quality" value={model} options={info.models.map((m) => [m.id, m.label])} onChange={(m) => { setModel(m); touch(); }} />
        <Hint>{choice.name}. Our 27-second Apache Construction test cost ${choice.testCost.toFixed(2)} in AI use with this setting.</Hint>
        <div style={{ fontSize: 13, color: badLength ? 'var(--err)' : undefined }}>Total length: {secs(total)} seconds{badLength ? `. Videos can be ${info.limits.minSeconds} to ${info.limits.maxSeconds} seconds.` : ''}</div>
        {unsure > 0 && (
          <label className="row" style={{ gap: 8, fontSize: 13, alignItems: 'flex-start', cursor: 'pointer' }}>
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} style={{ marginTop: 2 }} />
            <span>I checked the {unsure === 1 ? 'line' : `${unsure} lines`} marked "Check this" and {unsure === 1 ? 'it is' : 'they are'} true.</span>
          </label>
        )}
        <ErrorNote>{err || removeError}</ErrorNote>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn primary" disabled={sending || badLength || (unsure > 0 && !checked)} onClick={approve}><Icon name="play" size={14} /> {sending ? 'Sending…' : job.status === 'failed' ? 'Make the video again' : 'Approve and make the video'}</button>
          <button className="btn" disabled={sending} onClick={remove}>Delete storyboard</button>
        </div>
      </div>
    </div>
  );
}

function WordsCheck({ shot }) {
  if (!shot.words.trim()) return null;
  if (shot.check === 'exact') return <Hint style={{ marginTop: 5 }}>Found word for word on the website, in the Brief or in your prompt.</Hint>;
  if (shot.check === 'quoted') return <Hint style={{ marginTop: 5 }}>Based on: "{shot.quote}"</Hint>;
  return <div style={{ marginTop: 5, fontSize: 12, color: 'var(--err)' }}><b>Check this.</b> Not found on the website or in the Brief.</div>;
}

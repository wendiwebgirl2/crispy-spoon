import React from 'react'
import { Icon } from './shared.jsx'
import { api } from './api.js'

// Portal → Record (docs/ugc-plan.md, slice 3). The client records their own
// approved, client-recorded episodes: one take per longform part (teleprompter,
// 3-2-1 start, 10-second end countdown, auto-stop at 6:00), then one short take
// per shortform lead-in, then submits. Takes are usable as soon as they're submitted.

const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', padding: 16 };
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
// Same reading pace the Scripts editor uses for read time (~850 characters a minute).
const CHARS_PER_SEC = 850 / 60;
const END_WARN_SEC = 10;
// Clock reads live in event handlers / timers only (never during render).
const nowMs = () => Date.now();
const frameMs = () => performance.now();
const LEAD_NOTE = 'Stay where you are. Keep the same background, outfit, lighting and framing so these match your main recording.';

function pickMime(video) {
  const list = video
    ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
    : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
  if (typeof window === 'undefined' || !window.MediaRecorder) return '';
  return list.find((m) => window.MediaRecorder.isTypeSupported(m)) || '';
}

// Upload with progress (fetch has no upload progress).
function uploadTake(scriptId, slot, blob, duration, onProgress) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('slot', slot);
    fd.append('duration', String(Math.round(duration * 10) / 10));
    // Send the plain container type ("video/webm"), not the codec-qualified one
    // MediaRecorder reports — the codec list's comma breaks multipart parsing.
    const baseType = String(blob.type || '').split(';')[0] || 'video/webm';
    fd.append('file', new Blob([blob], { type: baseType }), `${slot.replace(':', '-')}.${/mp4/.test(baseType) ? 'mp4' : /^audio\/ogg/.test(baseType) ? 'ogg' : 'webm'}`);
    const x = new XMLHttpRequest();
    x.open('POST', `/api/portal/record/${scriptId}/take`);
    x.withCredentials = true;
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    x.onload = () => {
      let j = null; try { j = JSON.parse(x.responseText); } catch { /* not json */ }
      if (x.status >= 200 && x.status < 300 && j) resolve(j);
      else reject(new Error((j && j.error) || `Upload failed (${x.status}). Please try again.`));
    };
    x.onerror = () => reject(new Error('Network error — the recording was not uploaded. Please try again.'));
    x.send(fd);
  });
}

// ---- Section: list of episodes ------------------------------------------------
export function RecordSection({ onChanged }) {
  const [data, setData] = React.useState(null);
  const [err, setErr] = React.useState('');
  const [openId, setOpenId] = React.useState(null);
  const load = React.useCallback(() => { api.portalRecord().then(setData).catch((e) => setErr(e.message)); }, []);
  React.useEffect(() => { load(); }, [load]);

  const open = data && data.episodes.find((e) => e.scriptId === openId);
  if (open) {
    return <EpisodeRecorder ep={open} onBack={() => { setOpenId(null); load(); }} onChanged={() => { load(); if (onChanged) onChanged(); }} />;
  }
  const waiting = data ? data.episodes.filter((e) => !e.submittedAt) : [];
  const done = data ? data.episodes.filter((e) => e.submittedAt) : [];
  return (
    <div className="fade-in">
      <div style={{ marginBottom: 16 }}>
        <h1 style={{ fontFamily: 'var(--f-display)', fontSize: 28, lineHeight: 1.1, margin: '0 0 4px' }}>Record</h1>
        <div className="mono" style={{ color: 'var(--text-3)', fontSize: 13 }}>Your approved episodes, ready for you to record yourself.</div>
      </div>
      {err && <div className="mono" style={{ color: 'var(--accent)', marginBottom: 10 }}>{err}</div>}
      {!data ? <div className="mono" style={{ color: 'var(--text-4)' }}>Loading…</div> : (
        <>
          {!waiting.length && <div className="mono" style={{ color: 'var(--text-4)', padding: '18px 0' }}>Nothing to record right now. Approved episodes you record yourself will appear here.</div>}
          <div className="col" style={{ gap: 10 }}>
            {waiting.map((e) => (
              <div key={e.scriptId} style={{ ...card, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <Icon name={e.format === 'voice' ? 'mic' : 'cam'} size={18} />
                <div style={{ flex: 1, minWidth: 200 }}>
                  <strong>{e.label}</strong>
                  <div className="mono" style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 2 }}>
                    {e.format === 'voice' ? 'Voice' : 'Video'} · {e.parts} part{e.parts > 1 ? 's' : ''}{e.leadIns ? ` + ${e.leadIns} lead-in${e.leadIns > 1 ? 's' : ''}` : ''}
                    {e.recorded ? ` · ${e.recorded} of ${e.steps.length} recorded` : ''}
                  </div>
                </div>
                <button className="btn primary" onClick={() => setOpenId(e.scriptId)}>{e.recorded ? 'Continue' : 'Start'}</button>
              </div>
            ))}
          </div>
          {done.length > 0 && (
            <>
              <div className="label" style={{ margin: '22px 0 8px' }}>SUBMITTED</div>
              <div className="col" style={{ gap: 6 }}>
                {done.map((e) => (
                  <div key={e.scriptId} className="mono" style={{ fontSize: 13, color: 'var(--text-3)' }}>
                    <span style={{ color: 'var(--ok)' }}>✓</span> {e.label} — submitted {String(e.submittedAt).slice(0, 16)}
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

// ---- One episode: step-by-step recorder + review ---------------------------
function EpisodeRecorder({ ep: initial, onBack, onChanged }) {
  const [ep, setEp] = React.useState(initial);
  const video = ep.format === 'video';
  const firstOpen = () => { const i = ep.steps.findIndex((s) => !s.take); return i === -1 ? 'review' : i; };
  const [stepIdx, setStepIdx] = React.useState(firstOpen);
  const [stream, setStream] = React.useState(null);
  const [mediaErr, setMediaErr] = React.useState('');
  const [err, setErr] = React.useState('');
  const [phase, setPhase] = React.useState('idle');   // idle | countdown | recording | preview | uploading
  const [count, setCount] = React.useState(3);
  const [elapsed, setElapsed] = React.useState(0);
  const [take, setTake] = React.useState(null);        // { blob, url, duration }
  const [pct, setPct] = React.useState(0);
  const [speed, setSpeed] = React.useState(1);
  const [level, setLevel] = React.useState(0);
  const [submitted, setSubmitted] = React.useState(!!ep.submittedAt);

  const camRef = React.useRef(null);
  const promptRef = React.useRef(null);
  const recRef = React.useRef(null);
  const chunksRef = React.useRef([]);
  const startRef = React.useRef(0);
  const tickRef = React.useRef(null);
  const rafRef = React.useRef(null);
  const speedRef = React.useRef(1);
  const timersRef = React.useRef([]);
  React.useEffect(() => { speedRef.current = speed; }, [speed]);

  const step = stepIdx === 'review' ? null : ep.steps[stepIdx];
  const isPart = step && step.kind === 'part';

  // Camera / microphone for the whole session.
  React.useEffect(() => {
    let live = true; let s = null; let ctx = null; let raf = null;
    (async () => {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('This browser cannot record. Please use the latest Chrome, Safari or Edge.');
        s = await navigator.mediaDevices.getUserMedia(video
          ? { video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }, audio: { echoCancellation: true, noiseSuppression: true } }
          : { audio: { echoCancellation: true, noiseSuppression: true } });
        if (!live) { s.getTracks().forEach((t) => t.stop()); return; }
        setStream(s);
        // Simple input level meter so the client can see the mic is working.
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          ctx = new AC();
          const an = ctx.createAnalyser(); an.fftSize = 512;
          ctx.createMediaStreamSource(s).connect(an);
          const buf = new Uint8Array(an.fftSize);
          const loop = () => {
            an.getByteTimeDomainData(buf);
            let peak = 0; for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i] - 128));
            setLevel(Math.min(1, peak / 90));
            raf = requestAnimationFrame(loop);
          };
          loop();
        }
      } catch (e) {
        setMediaErr(e && e.name === 'NotAllowedError'
          ? `Please allow ${video ? 'camera and microphone' : 'microphone'} access in your browser, then reload this page.`
          : (e.message || 'Could not start the camera or microphone.'));
      }
    })();
    return () => {
      live = false;
      if (raf) cancelAnimationFrame(raf);
      if (ctx) ctx.close().catch(() => {});
      if (s) s.getTracks().forEach((t) => t.stop());
    };
  }, [video]);

  React.useEffect(() => { if (camRef.current && stream && video) camRef.current.srcObject = stream; }, [stream, video, phase, stepIdx]);

  const clearTimers = () => {
    timersRef.current.forEach(clearTimeout); timersRef.current = [];
    if (tickRef.current) clearInterval(tickRef.current); tickRef.current = null;
    if (rafRef.current) cancelAnimationFrame(rafRef.current); rafRef.current = null;
  };
  React.useEffect(() => () => { clearTimers(); if (recRef.current && recRef.current.state !== 'inactive') recRef.current.stop(); }, []);

  const resetPrompt = () => { if (promptRef.current) promptRef.current.scrollTop = 0; };

  const stopRecording = () => {
    clearTimers();
    const rec = recRef.current;
    if (rec && rec.state !== 'inactive') rec.stop();
  };

  const beginRecording = () => {
    const mimeType = pickMime(video);
    let rec;
    try {
      rec = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), ...(video ? { videoBitsPerSecond: 2_500_000 } : {}), audioBitsPerSecond: 128_000 });
    } catch (e) { setErr('Recording could not start: ' + e.message); setPhase('idle'); return; }
    chunksRef.current = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunksRef.current.push(e.data); };
    rec.onstop = () => {
      const duration = (nowMs() - startRef.current) / 1000;
      const blob = new Blob(chunksRef.current, { type: rec.mimeType || mimeType || (video ? 'video/webm' : 'audio/webm') });
      setTake({ blob, url: URL.createObjectURL(blob), duration });
      setPhase('preview');
    };
    recRef.current = rec;
    rec.start(1000);
    startRef.current = nowMs();
    setElapsed(0);
    setPhase('recording');
    tickRef.current = setInterval(() => {
      const s = (nowMs() - startRef.current) / 1000;
      setElapsed(s);
      if (s >= step.maxSec) stopRecording();   // hard stop at 6:00 (parts) / 0:30 (lead-ins)
    }, 200);
    // Teleprompter: scroll at reading pace so the text runs out about when the read does.
    const box = promptRef.current;
    if (isPart && box) {
      const readSec = Math.max(20, step.text.length / CHARS_PER_SEC);
      const pxPerSec = Math.max(0, box.scrollHeight - box.clientHeight) / readSec;
      let last = frameMs();
      let pos = box.scrollTop;   // keep the fractional position — scrollTop rounds tiny steps back to 0
      const loop = (now) => {
        pos += pxPerSec * speedRef.current * ((now - last) / 1000);
        box.scrollTop = pos;
        last = now;
        rafRef.current = requestAnimationFrame(loop);
      };
      rafRef.current = requestAnimationFrame(loop);
    }
  };

  const start = () => {
    if (!stream) return;
    setErr(''); resetPrompt();
    setPhase('countdown'); setCount(3);
    timersRef.current = [
      setTimeout(() => setCount(2), 1000),
      setTimeout(() => setCount(1), 2000),
      setTimeout(beginRecording, 3000),
    ];
  };

  const discard = () => {
    if (take) URL.revokeObjectURL(take.url);
    setTake(null); setElapsed(0); setPhase('idle'); resetPrompt();
  };

  const keep = async () => {
    if (!take) return;
    setPhase('uploading'); setPct(0); setErr('');
    try {
      const next = await uploadTake(ep.scriptId, step.slot, take.blob, take.duration, setPct);
      URL.revokeObjectURL(take.url);
      setTake(null); setEp(next); setPhase('idle'); setElapsed(0); resetPrompt();
      const after = next.steps.findIndex((s, i) => i > stepIdx && !s.take);
      const any = next.steps.findIndex((s) => !s.take);
      setStepIdx(after !== -1 ? after : any !== -1 ? any : 'review');
      if (onChanged) onChanged();
    } catch (e) { setErr(e.message); setPhase('preview'); }
  };

  const submit = async () => {
    setErr('');
    try { const v = await api.portalRecordSubmit(ep.scriptId); setEp(v); setSubmitted(true); if (onChanged) onChanged(); }
    catch (e) { setErr(e.message); }
  };

  const busy = phase === 'countdown' || phase === 'recording' || phase === 'uploading';
  const goStep = (i) => { if (busy) return; discard(); setStepIdx(i); };
  const remaining = step ? Math.max(0, step.maxSec - elapsed) : 0;

  // ---- Submitted ----
  if (submitted) {
    return (
      <div className="fade-in" style={{ ...card, textAlign: 'center', padding: 32 }}>
        <div style={{ fontSize: 34, color: 'var(--ok)' }}>✓</div>
        <h2 style={{ fontFamily: 'var(--f-display)', margin: '6px 0' }}>Thank you — {ep.label} is submitted.</h2>
        <div className="mono" style={{ color: 'var(--text-3)', fontSize: 13 }}>Your producer has been notified and will take it from here.</div>
        <button className="btn" style={{ marginTop: 18 }} onClick={onBack}><Icon name="arrow-l" size={12} /> Back to Record</button>
      </div>
    );
  }

  return (
    <div className="fade-in">
      <div className="row" style={{ alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <button className="btn sm" onClick={() => { if (!busy) { discard(); onBack(); } }} disabled={busy}><Icon name="arrow-l" size={12} /> Record</button>
        <strong style={{ fontSize: 17 }}>{ep.label}</strong>
        <span className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>{video ? 'Video' : 'Voice'}</span>
      </div>

      {/* step chips */}
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
        {ep.steps.map((s, i) => (
          <button key={s.slot} className="btn sm" onClick={() => goStep(i)} disabled={busy}
            style={{ borderColor: stepIdx === i ? 'var(--accent)' : 'var(--border)', color: s.take ? 'var(--ok)' : undefined }}>
            {s.take ? '✓ ' : ''}{s.label}
          </button>
        ))}
        <button className="btn sm" onClick={() => goStep('review')} disabled={busy}
          style={{ borderColor: stepIdx === 'review' ? 'var(--accent)' : 'var(--border)' }}>Review & submit</button>
      </div>

      {mediaErr && <div style={{ ...card, borderColor: 'var(--accent)', color: 'var(--accent)', marginBottom: 12 }}>{mediaErr}</div>}
      {err && <div className="mono" style={{ color: 'var(--accent)', marginBottom: 10 }}>{err}</div>}

      {step && (
        <>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
            <div className="label">{step.label.toUpperCase()}{isPart ? ` OF ${ep.parts}` : ''}</div>
            <div className="mono" style={{ fontSize: 13, color: phase === 'recording' ? 'var(--accent)' : 'var(--text-3)' }}>
              {phase === 'recording' ? '● REC ' : ''}{fmt(Math.min(elapsed, step.maxSec))} / {fmt(step.maxSec)}
            </div>
          </div>

          {step.kind === 'lead' && (
            <div style={{ ...card, borderColor: 'var(--gold)', marginBottom: 10, fontSize: 14 }}>{LEAD_NOTE}</div>
          )}

          {/* Teleprompter — sits above the camera preview so your eyes stay near the lens. */}
          <div ref={promptRef} style={{
            height: isPart ? 260 : 'auto', overflow: 'hidden', background: '#111', color: '#f5f0e6', borderRadius: 'var(--r-sm)',
            padding: isPart ? '24px 28px 200px' : '24px 28px', fontSize: isPart ? 28 : 30, lineHeight: 1.5, whiteSpace: 'pre-wrap',
            textAlign: isPart ? 'left' : 'center', marginBottom: 10, position: 'relative',
          }}>
            {step.text}
          </div>
          {isPart && (
            <div className="row" style={{ gap: 6, alignItems: 'center', marginBottom: 10 }}>
              <span className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>Scroll speed</span>
              <button className="btn sm" onClick={() => setSpeed((v) => Math.max(0.5, Math.round((v - 0.1) * 10) / 10))}>▼ Slower</button>
              <span className="mono" style={{ fontSize: 12, minWidth: 34, textAlign: 'center' }}>{speed.toFixed(1)}×</span>
              <button className="btn sm" onClick={() => setSpeed((v) => Math.min(2, Math.round((v + 0.1) * 10) / 10))}>▲ Faster</button>
            </div>
          )}

          {/* Camera preview / playback */}
          <div style={{ position: 'relative', background: '#000', borderRadius: 'var(--r-sm)', overflow: 'hidden', aspectRatio: video ? '16 / 9' : 'auto', minHeight: video ? 0 : 90, marginBottom: 10 }}>
            {phase === 'preview' || phase === 'uploading'
              ? (video
                ? <video key={'take-' + (take ? take.url : 'none')} src={take && take.url} controls playsInline style={{ width: '100%', height: '100%', display: 'block' }} />
                : <div style={{ padding: 20 }}><audio src={take && take.url} controls style={{ width: '100%' }} /></div>)
              : (video
                ? <video key="live-camera" ref={camRef} autoPlay muted playsInline style={{ width: '100%', height: '100%', objectFit: 'cover', transform: 'scaleX(-1)', display: 'block' }} />
                : <div style={{ padding: 24, display: 'flex', alignItems: 'center', gap: 12 }}>
                    <Icon name="mic" size={20} style={{ color: '#f5f0e6' }} />
                    <div style={{ flex: 1, height: 10, background: '#333', borderRadius: 5, overflow: 'hidden' }}>
                      <div style={{ width: `${Math.round(level * 100)}%`, height: '100%', background: 'var(--ok)', transition: 'width .08s' }} />
                    </div>
                  </div>)}
            {video && phase !== 'preview' && phase !== 'uploading' && (
              <div className="mono" style={{ position: 'absolute', left: 10, bottom: 8, fontSize: 12, color: '#fff', background: 'rgba(0,0,0,.45)', padding: '2px 8px', borderRadius: 4 }}>
                Stay centred in the frame
              </div>
            )}
            {phase === 'countdown' && (
              <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,.45)', color: '#fff', fontSize: 96, fontWeight: 700 }}>{count}</div>
            )}
            {phase === 'recording' && isPart && remaining <= END_WARN_SEC && (
              <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: 'rgba(30,24,20,.62)', color: '#fff', textShadow: '0 2px 8px rgba(0,0,0,.7)' }}>
                <div style={{ fontSize: 96, fontWeight: 700, lineHeight: 1 }}>{Math.ceil(remaining)}</div>
                <div className="mono" style={{ fontSize: 14, marginTop: 6 }}>Recording ends in {Math.ceil(remaining)} second{Math.ceil(remaining) === 1 ? '' : 's'}</div>
              </div>
            )}
          </div>

          <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {(phase === 'idle') && <button className="btn primary lg" onClick={start} disabled={!stream}>● {step.take ? 'Record again' : 'Record'}</button>}
            {phase === 'countdown' && <button className="btn lg" onClick={() => { clearTimers(); setPhase('idle'); }}>Cancel</button>}
            {phase === 'recording' && <button className="btn primary lg" onClick={stopRecording}>■ Stop</button>}
            {phase === 'preview' && <>
              <button className="btn lg" onClick={discard}>Retake</button>
              <button className="btn primary lg" onClick={keep}><Icon name="check" size={14} /> Keep{stepIdx < ep.steps.length - 1 ? ' & next' : ''}</button>
            </>}
            {phase === 'uploading' && <span className="mono" style={{ fontSize: 13 }}>Uploading… {pct}% — keep this page open</span>}
            {phase === 'idle' && step.take && <span className="mono" style={{ fontSize: 12, color: 'var(--ok)' }}>✓ You already have a take for this step. Record again to replace it.</span>}
          </div>
          {isPart && phase === 'idle' && (
            <div className="mono" style={{ fontSize: 12, color: 'var(--text-4)', marginTop: 10 }}>
              The script scrolls at a natural reading pace — adjust the speed any time. A countdown appears in the last {END_WARN_SEC} seconds, and recording stops at {fmt(step.maxSec)}.
            </div>
          )}
        </>
      )}

      {stepIdx === 'review' && (
        <div className="col" style={{ gap: 10 }}>
          {ep.steps.map((s, i) => (
            <div key={s.slot} style={card}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: s.take ? 8 : 0 }}>
                <strong>{s.take ? <span style={{ color: 'var(--ok)' }}>✓ </span> : null}{s.label}</strong>
                <button className="btn sm" onClick={() => goStep(i)}>{s.take ? 'Re-record' : 'Record'}</button>
              </div>
              {s.take
                ? (video
                  ? <video src={api.portalTakeUrl(s.take.id)} controls playsInline preload="metadata" style={{ width: '100%', maxHeight: 260, background: '#000', borderRadius: 4 }} />
                  : <audio src={api.portalTakeUrl(s.take.id)} controls preload="metadata" style={{ width: '100%' }} />)
                : <div className="mono" style={{ fontSize: 12, color: 'var(--accent)' }}>Not recorded yet</div>}
            </div>
          ))}
          <div className="row" style={{ gap: 10, alignItems: 'center', marginTop: 4 }}>
            <button className="btn primary lg" onClick={submit} disabled={!ep.complete}><Icon name="send" size={14} /> Submit episode</button>
            {!ep.complete && <span className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>Record every step to submit.</span>}
          </div>
        </div>
      )}
    </div>
  );
}

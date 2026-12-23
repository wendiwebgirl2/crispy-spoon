// src/api.js — single source of truth for backend access.
//
// Everything that talks to the backend goes through here. Two reasons:
//   1. ONE place holds the base URL. When the avatar/record backend later
//      moves off Railway (e.g. onto cast.cuecreative.com), you change ONE
//      line below and the whole dashboard follows. No component edits.
//   2. ONE place resolves the token. Today this is the demo invitation token;
//      when operator OAuth lands, you replace `currentToken()` with the
//      authenticated session and nothing else in the UI has to change.

// ---- Backend base URL -------------------------------------------------------
// The Railway API that serves consent / recordings / avatar-video routes.
// MIGRATION POINT: change this single string to repoint the whole app.
// VITE_API_BASE overrides it for a LOCAL dev run only (e.g. pointing at the
// staging API); production builds never set it, so they keep this address.
export const API_BASE = import.meta.env.VITE_API_BASE || "https://cue-caster-api-production.up.railway.app";

// ---- Token resolution (dev/testing phase, pre-auth) -------------------------
// Default demo invitation token. Open the bare dashboard and it "just works".
export const DEFAULT_TOKEN = "TESTTOKEN123";

// Returns ?token=... from the URL if present, else the default.
// Lets you test a different client's data without editing code:
//   https://your-dashboard/?token=SOMEOTHERTOKEN
// When OAuth arrives, this is the one function that changes.
export function currentToken() {
  try {
    const p = new URLSearchParams(window.location.search);
    return p.get("token") || DEFAULT_TOKEN;
  } catch {
    return DEFAULT_TOKEN;
  }
}

// ---- Low-level fetch helpers ------------------------------------------------
// Thin wrappers that prefix API_BASE, parse JSON, and throw on API-level
// failure ({ ok: false }) so callers can try/catch uniformly.

async function parse(resp) {
  let data;
  try {
    data = await resp.json();
  } catch {
    throw new Error(`HTTP ${resp.status} (no JSON body)`);
  }
  if (!resp.ok || data.ok === false) {
    throw new Error(data.error || `HTTP ${resp.status}`);
  }
  return data;
}

export async function apiGet(path) {
  const resp = await fetch(API_BASE + path, { method: "GET" });
  return parse(resp);
}

export async function apiPostJson(path, body) {
  const resp = await fetch(API_BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parse(resp);
}

export async function apiPutJson(path, body) {
  const resp = await fetch(API_BASE + path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parse(resp);
}

// Voice preview returns raw audio (audio/mpeg), not JSON. Returns an object URL
// the caller can drop into an <audio>; throws with the API error text on
// failure (e.g. an unsupported v3 setting).
export async function previewVoiceBlob(token, avatarId, body) {
  const resp = await fetch(
    API_BASE + "/api/avatars/" + encodeURIComponent(token) + "/" + encodeURIComponent(avatarId) + "/voice-preview",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) }
  );
  const ct = resp.headers.get("content-type") || "";
  if (!ct.includes("audio")) {
    let msg = "HTTP " + resp.status;
    try { const j = await resp.json(); msg = j.error || msg; } catch { /* keep */ }
    throw new Error(msg);
  }
  return URL.createObjectURL(await resp.blob());
}

// Pre-render check: the whole cast script in the exact voice the render will
// use (ElevenLabs takes are reused by the render, so this costs nothing extra).
// Returns { url, source } where source is 'elevenlabs' | 'heygen'.
// extra (Hedra casts): { engine, clean_pauses } so the preview is exactly the
// track Hedra will get.
export async function previewCastAudio(token, script, avatarId, extra = {}) {
  const resp = await fetch(API_BASE + "/api/videos/preview-audio", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, script, avatar_id: avatarId || null, ...extra }),
  });
  const ct = resp.headers.get("content-type") || "";
  if (!ct.includes("audio")) {
    let msg = "HTTP " + resp.status;
    try { const j = await resp.json(); msg = j.error || msg; } catch { /* keep */ }
    throw new Error(msg);
  }
  return { url: URL.createObjectURL(await resp.blob()), source: resp.headers.get("x-preview-source") || "elevenlabs" };
}

// For multipart uploads (e.g. recordings). Pass a FormData instance;
// the browser sets the multipart boundary header itself.
export async function apiPostForm(path, formData) {
  const resp = await fetch(API_BASE + path, { method: "POST", body: formData });
  return parse(resp);
}

export async function apiDelete(path) {
  const resp = await fetch(API_BASE + path, { method: "DELETE" });
  return parse(resp);
}

// ---- Domain calls: avatar videos (Studio) -----------------------------------
// These mirror the routes proven out by studio.html.

// List generated videos for the current token's client. The backend self-heals
// (re-polls HeyGen) on each call, so polling this is what completes renders.
export function listVideos(token = currentToken()) {
  return apiGet("/api/videos/" + encodeURIComponent(token));
}

// Kick off a new HeyGen render from a script.
// `hedra` = the Hedra-only settings (hedraBody() below); ignored by HeyGen casts.
export function generateVideo(script, { token = currentToken(), title, avatarId, caption, background, aspectRatio, backgroundAssetId, engine, expressiveness, motionPrompt, deliveryLabel, deliveryPrompt, backgroundFile, resolution, hedra } = {}) {
  return apiPostJson("/api/videos/generate", { token, script, title, avatar_id: avatarId, caption: !!caption, background: background || null, aspect_ratio: aspectRatio || null, background_asset_id: backgroundAssetId || null, engine: engine || null, expressiveness: expressiveness || null, motion_prompt: motionPrompt || null, delivery_label: deliveryLabel || null, delivery_prompt: deliveryPrompt || null, background_file: backgroundFile || null, resolution: resolution || null, ...(hedra || {}) });
}

// Hedra-only cast settings -> request fields. Only what the model accepts is
// ever sent on to Hedra (the server checks each against the model's schema).
export function hedraBody({ direction, quality, speakerPoint, durationS, focusX, focusY, preparedId, cleanPauses, textOnly } = {}) {
  return {
    text_only: textOnly === true,
    clean_pauses: cleanPauses !== false,
    hedra_prompt: direction || null,
    quality: quality || null,
    speaker_point: speakerPoint || null,
    duration_ms: durationS ? Math.round(Number(durationS) * 1000) : null,
    focus_x: focusX == null ? 0.5 : focusX,
    focus_y: focusY == null ? 0.5 : focusY,
    prepared_id: preparedId || null,
  };
}

// Prompt library: prompts that work well, saved for reuse (one list per account).
export function listPrompts(token) { return apiGet("/api/prompts/" + encodeURIComponent(token)); }
export function savePrompt(token, p) { return apiPostJson("/api/prompts", { token, ...p }); }
export function updatePrompt(token, id, p) { return apiPutJson(`/api/prompts/${encodeURIComponent(token)}/${encodeURIComponent(id)}`, p); }
export function deletePrompt(token, id) { return apiDelete(`/api/prompts/${encodeURIComponent(token)}/${encodeURIComponent(id)}`); }

// Before paying: the exact cropped photo + Hedra's own price. Spends nothing.
export function hedraPrepare(body) { return apiPostJson("/api/hedra/prepare", body); }
export function hedraAvatars(token) { return apiGet("/api/hedra/avatars/" + encodeURIComponent(token)); }
export function hedraVoices(token) { return apiGet("/api/hedra/voices/" + encodeURIComponent(token)); }
// One still from a recording at `t` seconds (an image URL for <img>).
export function hedraFrameUrl(token, recordingId, t) {
  return `${API_BASE}/api/hedra/recording-frame/${encodeURIComponent(token)}/${encodeURIComponent(recordingId)}?t=${encodeURIComponent(t)}`;
}
// Create a Hedra photo avatar. fields: { token, name, recording_id, t,
// from_avatar_id, voice_id, clone_voice_recording_id }, photoFile: optional File.
export async function createHedraAvatar(fields, photoFile) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v != null && v !== "") fd.append(k, v);
  if (photoFile) fd.append("photo", photoFile);
  return parse(await fetch(API_BASE + "/api/hedra/avatars", { method: "POST", body: fd }));
}

// Looks of a Hedra photo avatar: [{ id, name, url, width, height, shape, current }].
const hedraLookPath = (token, id) => "/api/hedra/avatars/" + encodeURIComponent(token) + "/" + encodeURIComponent(id) + "/looks";
export function hedraLooks(token, id) { return apiGet(hedraLookPath(token, id)); }
// Add a look. fields: { name, recording_id, t, from_avatar_id, from_look_id, use }, photoFile: optional File.
export async function addHedraLook(token, id, fields, photoFile) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v != null && v !== "") fd.append(k, v);
  if (photoFile) fd.append("photo", photoFile);
  return parse(await fetch(API_BASE + hedraLookPath(token, id), { method: "POST", body: fd }));
}
export function switchHedraLook(token, id, lookId) { return apiPutJson(hedraLookPath(token, id) + "/" + encodeURIComponent(lookId) + "/use", {}); }
export async function deleteHedraLook(token, id, lookId) {
  return parse(await fetch(API_BASE + hedraLookPath(token, id) + "/" + encodeURIComponent(lookId), { method: "DELETE" }));
}

// Saved cast settings (Studio presets), shared across the account.
export function listCastPresets(token) { return apiGet("/api/cast-presets/" + encodeURIComponent(token)); }
export function saveCastPreset(token, { name, avatar_id, settings }) { return apiPostJson("/api/cast-presets", { token, name, avatar_id, settings }); }
export function updateCastPreset(token, id, { name, avatar_id, settings }) { return apiPutJson("/api/cast-presets/" + encodeURIComponent(token) + "/" + encodeURIComponent(id), { name, avatar_id, settings }); }
export async function deleteCastPreset(token, id) {
  return parse(await fetch(API_BASE + "/api/cast-presets/" + encodeURIComponent(token) + "/" + encodeURIComponent(id), { method: "DELETE" }));
}

// Hedra engine: { enabled, models: [{ id, label, longform, note }] }. A server
// without the Hedra code (404) or with it switched off reads as disabled, and
// the picker then simply doesn't show Hedra.
export async function hedraModels() {
  try { return await apiGet("/api/hedra/models"); } catch { return { enabled: false, models: [] }; }
}

// How the picker groups Hedra's models, by what happens to the client's voice.
// A server from before `kind` existed only had lip-synced models.
export const HEDRA_GROUPS = [
  { kind: "voice", label: "Talking avatar (your voice track)", hint: "Animates the avatar's photo, lip-synced to the voice track." },
  { kind: "reference", label: "HappyWan + voice-guided video", hint: "The photo and voice only guide the video: the voice and words can come out different from the script.",
    warn: "This model uses the voice as a guide, not a script. Watch the finished video against the approved script before it goes to the client." },
  { kind: "scene", label: "Scenes from the photo (no client voice)", hint: "Makes a scene from the avatar's photo and your direction. The script is NOT spoken.",
    warn: "This model does not use the client's voice, and the script is not spoken." },
  { kind: "text", label: "Prompt only (no photo or voice)", hint: "Text-to-video: made only from your written prompt. The script is NOT spoken." },
];
export const hedraKind = (m) => (m && m.kind) || "voice";
// The wanted resolution if offered, else the closest below it, else the lowest
// (the same rule the server uses).
export function pickHedraRes(offered, wanted) {
  if (!offered || !offered.length || offered.includes(wanted)) return wanted;
  const px = (r) => (/k$/i.test(r) ? parseInt(r, 10) * 1000 : parseInt(r, 10) || 0);
  const asc = offered.slice().sort((a, b) => px(a) - px(b));
  return asc.filter((r) => px(r) <= (px(wanted) || 1080)).pop() || asc[0];
}

// Shared label for a cast engine: stored values ('avatar_v', 'hedra') and
// picker values ('hedra:<model>').
export function engineName(e, models) {
  if (!e) return "";
  if (e === "avatar_v") return "Avatar V";
  if (e === "avatar_iv") return "Avatar IV";
  if (e === "avatar_iii") return "Avatar III";
  if (e === "hedra") return "Hedra";
  if (String(e).startsWith("hedra:")) {
    const id = String(e).slice(6);
    const m = (models || []).find((x) => x.id === id);
    return "Hedra · " + (m ? m.label : id);
  }
  return "";
}

// ---- Domain calls: consent + recordings (Onboarding) ------------------------
// Wired in the onboarding slice; defined here so all backend access lives
// in one file.

export function getConsent(token = currentToken()) {
  return apiGet("/api/consent/" + encodeURIComponent(token));
}

export function postConsent(signedName, token = currentToken()) {
  return apiPostJson("/api/consent", { token, signed_name: signedName });
}

export function uploadRecording(blob, { token = currentToken(), filename = "take.webm" } = {}) {
  const form = new FormData();
  form.append("token", token);
  form.append("video", blob, filename);
  return apiPostForm("/api/recordings", form);
}

// List the R2 masters for a token's client (the read-back route).
// Build a HeyGen twin from an uploaded recording. Nothing in the dashboard
// called this before, so there was no way to build a twin from the UI at all.
export function createAvatarFromRecording(token, recordingId, name) {
  return apiPostJson("/api/avatars/create-from-recording", { token, recording_id: recordingId, name: name || null });
}

export function listRecordings(token = currentToken()) {
  return apiGet("/api/recordings/" + encodeURIComponent(token));
}

// Get a short-lived signed download URL for one recording master.
export function recordingDownloadUrl(recordingId, token = currentToken()) {
  return apiGet(
    "/api/recordings/" + encodeURIComponent(token) +
    "/" + encodeURIComponent(recordingId) + "/url"
  );
}

// Permanently delete a recording master (R2 object + DB row).
export function deleteRecording(recordingId, token = currentToken()) {
  return apiDelete(
    "/api/recordings/" + encodeURIComponent(token) +
    "/" + encodeURIComponent(recordingId)
  );
}

// Delete a generated video (avatar clip).
export function deleteVideo(videoId, token = currentToken()) {
  return apiDelete(
    "/api/videos/" + encodeURIComponent(token) +
    "/" + encodeURIComponent(videoId)
  );
}

// Rename a generated video (avatar clip).
export function renameVideo(videoId, title, token = currentToken()) {
  return apiPostJson(
    "/api/videos/" + encodeURIComponent(token) +
    "/" + encodeURIComponent(videoId) + "/rename",
    { title }
  );
}

// Extract an MP3 from a rendered video URL (same-origin tools endpoint).
export async function castAudioBlob(videoUrl) {
  const resp = await fetch("/api/tools/audio-from-url", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: videoUrl }),
  });
  if (!resp.ok) {
    let msg = "audio extract failed";
    try { const j = await resp.json(); msg = j.error || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return resp.blob();
}

// Download a copy of a rendered avatar video with its audio track boosted
// (HeyGen owns the voice for a video cast, so this is the only lever — a
// post-render pass, same idea as the ElevenLabs audio-cast Volume control
// but applied after the fact since HeyGen's API has no gain setting at
// render time). The original cast is untouched; this is a separate download.
export async function castBoostedVideoBlob(videoUrl, gainDb) {
  const resp = await fetch("/api/tools/video-boost-from-url", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: videoUrl, gainDb }),
  });
  if (!resp.ok) {
    let msg = "volume boost failed";
    try { const j = await resp.json(); msg = j.error || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return resp.blob();
}

// Render an audiogram (frequency-bar waveform) video from a cast video URL.
export async function castWaveformBlob(mediaUrl, coverUrl) {
  const resp = await fetch("/api/tools/waveform-from-url", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mediaUrl, coverUrl }),
  });
  if (!resp.ok) {
    let msg = "waveform render failed";
    try { const j = await resp.json(); msg = j.error || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return resp.blob();
}

// Start a background waveform render (returns immediately — poll episodeWaveformStatus for completion).
export async function episodeWaveformStart(cid, epId) {
  const resp = await fetch(`/api/clients/${cid}/episodes/${epId}/waveform`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  let data = {};
  try { data = await resp.json(); } catch { /* ignore */ }
  if (!resp.ok) throw new Error(data.error || "Could not start waveform render.");
  return data;
}

// Poll the background waveform job. Returns { status: 'none'|'pending'|'ready'|'error', error }.
export async function episodeWaveformStatus(cid, epId) {
  const resp = await fetch(`/api/clients/${cid}/episodes/${epId}/waveform`, { credentials: "same-origin" });
  let data = {};
  try { data = await resp.json(); } catch { /* ignore */ }
  if (!resp.ok) throw new Error(data.error || "Could not check waveform status.");
  return data;
}

// Direct, repeatable download URL for the finished waveform video.
export function episodeWaveformFileUrl(cid, epId) {
  return `/api/clients/${cid}/episodes/${epId}/waveform/file`;
}

// Replace the face image for a recording's avatar and rebuild it (voice kept).
export function refaceRecording(recordingId, file, token = currentToken()) {
  const form = new FormData();
  form.append("image", file, (file && file.name) || "face.jpg");
  return apiPostForm(
    "/api/recordings/" + encodeURIComponent(token) +
    "/" + encodeURIComponent(recordingId) + "/reface",
    form
  );
}

// ============================================================================
// VoiceCast API (same-origin) — clients, brief, scripts.
//
// Separate from the Railway backend above. The dashboard is served from
// cast.cuecreative.com, SAME ORIGIN as this VoiceCast /api, so the auth cookie
// rides along automatically and there is no CORS. This is where clients,
// briefs, and Claude script generation live (Hetzner box, not Railway).
// ============================================================================

const VC_BASE = "/api";

async function vcReq(pathname, opts = {}) {
  let res;
  try {
    res = await fetch(VC_BASE + pathname, {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
      ...opts,
    });
  } catch {
    throw new Error("Network error — could not reach the API.");
  }
  if (res.status === 401) {
    // session expired or not signed in — bounce to the login page
    // Keep the section the link pointed at (e.g. #record) through sign-in.
    const next = (window.location.hash || '').slice(1);
    window.location.href = "/login.html" + (/^[a-z-]{1,30}$/.test(next) ? "?next=" + next : "");
    throw new Error("Not authenticated");
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export const api = {
  listClients: () => vcReq("/clients"),
  listAvatars: (token) => apiGet("/api/avatars/" + encodeURIComponent(token)),
  listRecordings: (token) => apiGet("/api/recordings/" + encodeURIComponent(token)),
  deleteAvatar: (token, id) => apiDelete("/api/avatars/" + encodeURIComponent(token) + "/" + encodeURIComponent(id)),
  listVideos: (token) => apiGet("/api/videos/" + encodeURIComponent(token)),
  deleteRecording: (recId, token) => apiDelete("/api/recordings/" + encodeURIComponent(token) + "/" + encodeURIComponent(recId)),
  deleteVideo: (videoId, token) => apiDelete("/api/videos/" + encodeURIComponent(token) + "/" + encodeURIComponent(videoId)),
  listAvatarLooks: (token, groupId) => apiGet("/api/avatars/" + encodeURIComponent(token) + "/looks?group_id=" + encodeURIComponent(groupId)),
  setAvatarLook: (token, avatarId, heygenAvatarId, imageUrl) => apiPostJson("/api/avatars/" + encodeURIComponent(token) + "/set-look", { avatar_id: avatarId, heygen_avatar_id: heygenAvatarId, image_url: imageUrl || null }),
  setAvatarVoice: (token, avatarId, settings) => apiPutJson("/api/avatars/" + encodeURIComponent(token) + "/" + encodeURIComponent(avatarId) + "/voice", settings),
  previewAvatarVoice: (token, avatarId, body) => previewVoiceBlob(token, avatarId, body),
  getClient: (id) => vcReq(`/clients/${id}`),
  createClient: (payload) => vcReq("/clients", { method: "POST", body: JSON.stringify(payload) }),
  renameClient: (id, payload) => vcReq(`/clients/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  // Episode Log cadence: week-1 anchor date + the fixed weekday the blog goes out.
  // Same PATCH /clients/:id endpoint as renameClient — only the fields present change.
  updateClientCadence: (id, { startDate, blogDay, postTime }) => vcReq(`/clients/${id}`, { method: "PATCH", body: JSON.stringify({ startDate, blogDay, postTime }) }),
  deleteClient: (id) => vcReq(`/clients/${id}`, { method: "DELETE" }),
  // ---- client lifecycle: baseline reports, retire, purge (admin only) ----
  lifecycle: (id) => vcReq(`/clients/${id}/lifecycle`),
  lifecyclePreview: (id) => vcReq(`/clients/${id}/lifecycle/preview`),
  saveBaseline: (id, payload) => vcReq(`/clients/${id}/lifecycle/baseline`, { method: "POST", body: JSON.stringify(payload) }),
  retireClient: (id, payload) => vcReq(`/clients/${id}/lifecycle/retire`, { method: "POST", body: JSON.stringify(payload) }),
  reactivateClient: (id) => vcReq(`/clients/${id}/lifecycle/reactivate`, { method: "POST", body: "{}" }),
  purgeClientNow: (id, payload) => vcReq(`/clients/${id}/lifecycle/purge-now`, { method: "POST", body: JSON.stringify(payload) }),
  lifecycleReportUrl: (id) => `${VC_BASE}/clients/${id}/lifecycle/report.pdf`,
  socialHandover: (id) => vcReq(`/clients/${id}/lifecycle/social`),
  disconnectSocial: (id) => vcReq(`/clients/${id}/lifecycle/social/disconnect`, { method: "POST", body: "{}" }),
  markHandedOver: (id, platform, done) => vcReq(`/clients/${id}/lifecycle/social/handover`, { method: "POST", body: JSON.stringify({ platform, done }) }),
  getBrief: (id) => vcReq(`/clients/${id}/brief`),
  putBrief: (id, payload) => vcReq(`/clients/${id}/brief`, { method: "PUT", body: JSON.stringify(payload) }),
  verifyBriefQA: (id, name) => vcReq(`/clients/${id}/brief/qa`, { method: "PUT", body: JSON.stringify({ name }) }),
  suggestHashtags: (id) => vcReq(`/clients/${id}/brief/hashtags/suggest`, { method: "POST", body: "{}" }),
  listTopics: (id) => vcReq(`/clients/${id}/topics`),
  // opts: { jobNumber, preset, extra } — all optional; addTopic omits a key
  // entirely if unset (server defaults), updateTopic only touches keys present
  // in `opts` so a caller can patch just one field.
  addTopic: (id, text, opts = {}) => vcReq(`/clients/${id}/topics`, { method: "POST", body: JSON.stringify({
    text, job_number: opts.jobNumber || null, preset: opts.preset, extra: opts.extra,
  }) }),
  updateTopic: (id, tid, text, opts = {}) => {
    const body = { text };
    if ('jobNumber' in opts) body.job_number = opts.jobNumber || null;
    if ('preset' in opts) body.preset = opts.preset;
    if ('extra' in opts) body.extra = opts.extra;
    return vcReq(`/clients/${id}/topics/${tid}`, { method: "PUT", body: JSON.stringify(body) });
  },
  deleteTopic: (id, tid) => vcReq(`/clients/${id}/topics/${tid}`, { method: "DELETE" }),
  listClientInvites: (id) => vcReq(`/clients/${id}/invites`),
  // Cast approval workflow. Railway owns the cast; voicecast owns whether it
  // has been approved, keyed on the Railway video id.
  listCasts: (id) => vcReq(`/clients/${id}/casts`),
  castUpsert: (id, railwayVideoId, title, jobNumber, scriptId, part) =>
    vcReq(`/clients/${id}/casts/upsert`, { method: "POST", body: JSON.stringify({ railwayVideoId, title, jobNumber, scriptId, part: part || undefined }) }),
  alerts: () => vcReq('/alerts'),
  listChanges: () => vcReq('/alerts/changes'),
  clearChange: (type, id) => vcReq('/alerts/changes/clear', { method: 'POST', body: JSON.stringify({ type, id }) }),
  attention: () => vcReq('/alerts/attention'),
  dismissAttention: (code, id) => vcReq('/alerts/attention/dismiss', { method: 'POST', body: JSON.stringify({ code, id }) }),
  myTasks: () => vcReq('/alerts/my-tasks'),
  getActivity: (qs = '') => vcReq('/activity' + qs),
  productionReport: (qs = '') => vcReq('/report/production' + qs),
  episodeStatus: (clientId) => vcReq('/episode-status' + (clientId ? `?clientId=${encodeURIComponent(clientId)}` : '')),
  airSchedule: (qs = '') => vcReq('/report/air-schedule' + qs),
  episodeReport: (qs = '') => vcReq('/report/episodes' + qs),
  billingOverview: (qs = '') => vcReq('/billing/overview' + qs),
  billingRates: () => vcReq('/billing/rates'),
  saveBillingRates: (body) => vcReq('/billing/rates', { method: 'PUT', body: JSON.stringify(body) }),
  billingTiers: () => vcReq('/billing/tiers'),
  saveBillingTiers: (body) => vcReq('/billing/tiers', { method: 'PUT', body: JSON.stringify(body) }),
  setClientTier: (clientId, body) => vcReq(`/billing/tiers/clients/${clientId}`, { method: 'PUT', body: JSON.stringify(body) }),
  tierStatus: (clientId) => vcReq(`/billing/tiers/status/${clientId}`),
  setCastApproval: (id, railwayVideoId, status, title, extra) =>
    vcReq(`/clients/${id}/casts/approval`, { method: "POST", body: JSON.stringify({ railwayVideoId, status, title, ...(extra ? { approvalMethod: extra.method, approvalMethodNote: extra.note } : {}) }) }),
  sendCastForReview: (id, railwayVideoId, title, email, note) =>
    vcReq(`/clients/${id}/casts/send`, { method: "POST", body: JSON.stringify({ railwayVideoId, title, ...(email ? { email } : {}), ...(note ? { note } : {}) }) }),
  addCastToPlanner: (id, railwayVideoId, title, scheduledFor) =>
    vcReq(`/clients/${id}/casts/planner`, { method: "POST", body: JSON.stringify({ railwayVideoId, title, scheduledFor }) }),
  listAllInvites: () => vcReq(`/invites`),
  listCredentials: (id) => vcReq(`/clients/${id}/credentials`),
  addCredential: (id, payload) => vcReq(`/clients/${id}/credentials`, { method: "POST", body: JSON.stringify(payload) }),
  updateCredential: (id, credId, payload) => vcReq(`/clients/${id}/credentials/${credId}`, { method: "PUT", body: JSON.stringify(payload) }),
  deleteCredential: (id, credId) => vcReq(`/clients/${id}/credentials/${credId}`, { method: "DELETE" }),
  verifyCredential2fa: (id, credId, verified, name) => vcReq(`/clients/${id}/credentials/${credId}/twofa`, { method: "PUT", body: JSON.stringify({ verified, name }) }),
  getContract: (id) => vcReq(`/clients/${id}/contract`),
  saveContract: (id, payload) => vcReq(`/clients/${id}/contract`, { method: "PUT", body: JSON.stringify(payload) }),
  sendContract: (id, email) => vcReq(`/clients/${id}/contract/send`, { method: "POST", body: JSON.stringify({ email: email || "" }) }),
  voidContract: (id) => vcReq(`/clients/${id}/contract/void`, { method: "POST", body: "{}" }),
  countersignContract: (id, name) => vcReq(`/clients/${id}/contract/countersign`, { method: "POST", body: JSON.stringify({ name }) }),
  contractPdfUrl: (id) => `${VC_BASE}/clients/${id}/contract/pdf`,
  // Shared talent library + HeyGen look generation (voicecast -> Railway).
  talentList: () => vcReq(`/talent`),
  talentVoices: () => vcReq(`/talent/voices`),
  talentVoiceLibrary: (params) => vcReq(`/talent/voices/library?${new URLSearchParams(params)}`),
  talentAddLibraryVoice: (body) => vcReq(`/talent/voices/library/add`, { method: 'POST', body: JSON.stringify(body) }),
  talentStock: (pageToken) => vcReq(`/talent/stock${pageToken ? `?token=${encodeURIComponent(pageToken)}` : ''}`),
  talentStockLooks: (groupId) => vcReq(`/talent/stock/${encodeURIComponent(groupId)}/looks`),
  talentCreate: (payload) => vcReq(`/talent`, { method: "POST", body: JSON.stringify(payload) }),
  // Multipart (video file): headers {} drops the JSON content type so the browser sets the boundary.
  talentFromVideo: (formData) => vcReq(`/talent/from-video`, { method: "POST", body: formData, headers: {} }),
  talentUpdate: (id, payload) => vcReq(`/talent/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(payload) }),
  talentDelete: (id) => vcReq(`/talent/${encodeURIComponent(id)}`, { method: "DELETE" }),
  talentLooks: (groupId) => vcReq(`/talent/looks?group_id=${encodeURIComponent(groupId)}`),
  talentLook: (lookId) => vcReq(`/talent/looks/${encodeURIComponent(lookId)}`),
  talentNewLook: (payload) => vcReq(`/talent/looks`, { method: "POST", body: JSON.stringify(payload) }),
  analytics: (id) => vcReq(`/clients/${id}/analytics`),
  analyticsRange: (id, from, to) => vcReq(`/clients/${id}/analytics/range?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  refreshAnalytics: (id) => vcReq(`/clients/${id}/analytics/refresh`, { method: "POST", body: "{}" }),
  setPostRemoved: (id, postId, removed) => vcReq(`/clients/${id}/analytics/posts/${postId}/removed`, { method: "POST", body: JSON.stringify({ removed }) }),
  analyticsReportUrl: (id, from, to) => `${VC_BASE}/clients/${id}/analytics/report.pdf?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  emailAnalyticsReport: (id, payload) => vcReq(`/clients/${id}/analytics/report/email`, { method: "POST", body: JSON.stringify(payload) }),
  aiCheck: (id) => vcReq(`/clients/${id}/ai-check`),
  aiCheckResult: (id, checkId) => vcReq(`/clients/${id}/ai-check/checks/${checkId}`),
  runAiCheck: (id, payload) => vcReq(`/clients/${id}/ai-check/run`, { method: "POST", body: JSON.stringify(payload || {}) }),
  // Account-wide on/off per AI engine: off = ['grok', ...]. Returns the overview.
  setAiEngines: (id, off) => vcReq(`/clients/${id}/ai-check/engines`, { method: "PUT", body: JSON.stringify({ off }) }),
  saveAiCheckConfig: (id, payload) => vcReq(`/clients/${id}/ai-check/config`, { method: "PUT", body: JSON.stringify(payload) }),
  addAiPrompts: (id, texts) => vcReq(`/clients/${id}/ai-check/prompts`, { method: "POST", body: JSON.stringify({ texts }) }),
  updateAiPrompt: (id, pid, payload) => vcReq(`/clients/${id}/ai-check/prompts/${pid}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteAiPrompt: (id, pid) => vcReq(`/clients/${id}/ai-check/prompts/${pid}`, { method: "DELETE" }),
  suggestAiPrompts: (id) => vcReq(`/clients/${id}/ai-check/prompts/suggest`, { method: "POST", body: "{}" }),
  setAiBaseline: (id, checkId) => vcReq(`/clients/${id}/ai-check/checks/${checkId}/baseline`, { method: "POST", body: "{}" }),
  aiReportUrl: (id, checkId) => `${VC_BASE}/clients/${id}/ai-check/report.pdf${checkId ? `?check=${checkId}` : ''}`,
  emailAiReport: (id, payload) => vcReq(`/clients/${id}/ai-check/report/email`, { method: "POST", body: JSON.stringify(payload) }),
  getOnboarding: (id) => vcReq(`/clients/${id}/onboarding`),
  updateOnboardingTask: (id, taskId, payload) => vcReq(`/clients/${id}/onboarding/${taskId}`, { method: "PUT", body: JSON.stringify(payload) }),
  addOnboardingTask: (id, label, assignee) => vcReq(`/clients/${id}/onboarding`, { method: "POST", body: JSON.stringify({ label, assignee: assignee || undefined }) }),
  deleteOnboardingTask: (id, taskId) => vcReq(`/clients/${id}/onboarding/${taskId}`, { method: "DELETE" }),
  setOnboardingBookingUrl: (id, url) => vcReq(`/clients/${id}/onboarding/settings/booking-url`, { method: "PUT", body: JSON.stringify({ url }) }),
  listAssets: (id) => vcReq(`/clients/${id}/assets`),
  deleteAsset: (id, assetId) => vcReq(`/clients/${id}/assets/${assetId}`, { method: "DELETE" }),
  // Episode thumbnail by episode number + slot (lf|pod|sf1|sf2|sf3) — works
  // before the piece exists; the server also sets the piece's image if it does.
  uploadThumb: async (id, episodeNumber, slot, file) => {
    const fd = new FormData();
    fd.append("episode_number", String(episodeNumber));
    fd.append("slot", slot);
    fd.append("file", file);
    const res = await fetch(`${VC_BASE}/clients/${id}/assets/thumb`, { method: "POST", credentials: "same-origin", body: fd });
    if (!res.ok) { let e; try { e = (await res.json()).error; } catch { /* ignore */ } throw new Error(e || `Upload failed (${res.status})`); }
    return res.json();
  },
  deleteThumb: (id, episodeNumber, slot) => vcReq(`/clients/${id}/assets/thumb?episode_number=${encodeURIComponent(episodeNumber)}&slot=${encodeURIComponent(slot)}`, { method: "DELETE" }),
  addAssetLink: (id, kind, link, name) => vcReq(`/clients/${id}/assets/link`, { method: "POST", body: JSON.stringify({ kind, link, name }) }),
  assetFileUrl: (id, assetId) => `${VC_BASE}/clients/${id}/assets/${assetId}/file`,
  renderMontage: (id, payload) => vcReq(`/clients/${id}/montage/render`, { method: "POST", body: JSON.stringify(payload) }),
  // Motion graphics (Montage): prompt -> storyboard -> video. Work runs on the server.
  motionInfo: (id) => vcReq(`/clients/${id}/motion`),
  motionSaveTemplate: (id, t) => vcReq(`/clients/${id}/motion/templates`, { method: "POST", body: JSON.stringify(t) }),
  motionUpdateTemplate: (id, tid, t) => vcReq(`/clients/${id}/motion/templates/${tid}`, { method: "PUT", body: JSON.stringify(t) }),
  motionResetTemplate: (id, tid) => vcReq(`/clients/${id}/motion/templates/${tid}/reset`, { method: "POST" }),
  motionDeleteTemplate: (id, tid) => vcReq(`/clients/${id}/motion/templates/${tid}`, { method: "DELETE" }),
  motionJobs: (id) => vcReq(`/clients/${id}/motion/jobs`),
  motionCreate: (id, payload) => vcReq(`/clients/${id}/motion/jobs`, { method: "POST", body: JSON.stringify(payload) }),
  motionSave: (id, jid, payload) => vcReq(`/clients/${id}/motion/jobs/${jid}`, { method: "PUT", body: JSON.stringify(payload) }),
  motionApprove: (id, jid, payload) => vcReq(`/clients/${id}/motion/jobs/${jid}/approve`, { method: "POST", body: JSON.stringify(payload) }),
  motionRewrite: (id, jid) => vcReq(`/clients/${id}/motion/jobs/${jid}/rewrite`, { method: "POST" }),
  motionCancel: (id, jid) => vcReq(`/clients/${id}/motion/jobs/${jid}/cancel`, { method: "POST" }),
  motionCopy: (id, jid) => vcReq(`/clients/${id}/motion/jobs/${jid}/copy`, { method: "POST" }),
  motionDelete: (id, jid) => vcReq(`/clients/${id}/motion/jobs/${jid}`, { method: "DELETE" }),
  // extra: { episode_number, link } — montage images belong to one episode;
  // a template can carry a link (e.g. Canva) alongside its file.
  uploadAsset: async (id, kind, file, extra = {}) => {
    const fd = new FormData();
    fd.append("kind", kind);
    if (extra.episode_number) fd.append("episode_number", String(extra.episode_number));
    if (extra.link) fd.append("link", extra.link);
    fd.append("file", file);
    const res = await fetch(`${VC_BASE}/clients/${id}/assets`, { method: "POST", credentials: "same-origin", body: fd });
    if (!res.ok) { let e; try { e = (await res.json()).error; } catch { /* ignore */ } throw new Error(e || `Upload failed (${res.status})`); }
    return res.json();
  },
  revealCredential: (id, credId) => vcReq(`/clients/${id}/credentials/${credId}/reveal`),
  getPodcastFeed: (id) => vcReq(`/clients/${id}/podcast-feed`),
  putPodcastFeed: (id, payload) => vcReq(`/clients/${id}/podcast-feed`, { method: "PUT", body: JSON.stringify(payload) }),
  getDistribution: (id) => vcReq(`/clients/${id}/distribution`),
  youtubeStatus: (id) => vcReq(`/clients/${id}/distribution/youtube-status`),
  metaStatus: (id) => vcReq(`/clients/${id}/distribution/meta-status`),
  channelStatus: (id, channel) => vcReq(`/clients/${id}/distribution/channel-status/${channel}`),
  // Every platform connected on the client's Upload-Post profile: { profile, platforms: [...] | null }.
  connectedPlatforms: (id) => vcReq(`/clients/${id}/distribution/connected`),
  putDistribution: (id, payload) => vcReq(`/clients/${id}/distribution`, { method: "PUT", body: JSON.stringify(payload) }),
  createInvite: (id, payload) => vcReq(`/clients/${id}/invites`, { method: "POST", body: JSON.stringify(payload) }),
  deleteInvite: (clientId, inviteId) => vcReq(`/clients/${clientId}/invites/${inviteId}`, { method: "DELETE" }),
  channels: (id) => vcReq(`/clients/${id}/scripts/channels`),
  listScripts: (id) => vcReq(`/clients/${id}/scripts`),
  generate: (id, payload) => vcReq(`/clients/${id}/scripts/generate`, { method: "POST", body: JSON.stringify(payload) }),
  manual: (id, payload) => vcReq(`/clients/${id}/scripts/manual`, { method: "POST", body: JSON.stringify(payload) }),
  updateScript: (id, sid, payload) => vcReq(`/clients/${id}/scripts/${sid}`, { method: "PUT", body: JSON.stringify(payload) }),
  swapEpisodes: (id, a, b, preview, reason) => vcReq(`/clients/${id}/scripts/swap-episodes`, { method: "POST", body: JSON.stringify({ a, b, preview: !!preview, reason: reason || undefined }) }),
  listHolds: (id) => vcReq(`/clients/${id}/scripts/holds`),
  holdEpisode: (id, ep, opts = {}) => vcReq(`/clients/${id}/scripts/hold`, { method: "POST", body: JSON.stringify({ ep, ...opts }) }),
  setHoldUntil: (id, holdId, until) => vcReq(`/clients/${id}/scripts/holds/${holdId}`, { method: "PUT", body: JSON.stringify({ until: until || null }) }),
  resumeHold: (id, holdId) => vcReq(`/clients/${id}/scripts/holds/${holdId}/resume`, { method: "POST", body: "{}" }),
  scriptNoteHistory: (cid, sid) => vcReq(`/clients/${cid}/scripts/${sid}/note-history`),
  teamNotes: (cid, { episodeId, scriptId }) => vcReq(`/clients/${cid}/notes?` + (episodeId ? `episodeId=${episodeId}` : `scriptId=${scriptId}`)),
  addTeamNote: (cid, payload) => vcReq(`/clients/${cid}/notes`, { method: "POST", body: JSON.stringify(payload) }),
  deleteTeamNote: (cid, noteId) => vcReq(`/clients/${cid}/notes/${noteId}`, { method: "DELETE" }),
  renameScriptTopic: (id, from, to) => vcReq(`/clients/${id}/scripts/topic/rename`, { method: "POST", body: JSON.stringify({ from, to }) }),
  deleteScriptsByTopic: (id, topic) => vcReq(`/clients/${id}/scripts/topic/delete`, { method: "POST", body: JSON.stringify({ topic }) }),
  deleteScript: (id, sid) => vcReq(`/clients/${id}/scripts/${sid}`, { method: "DELETE" }),
  // Who delivers the episode: 'avatar' | 'ugc_video' | 'ugc_voice' (applies to the whole episode set).
  setProductionMode: (id, sid, mode) => vcReq(`/clients/${id}/scripts/${sid}/production-mode`, { method: "PUT", body: JSON.stringify({ mode }) }),
  // Email the client that a client-recorded episode is ready to record (link opens portal → Record).
  sendRecordRequest: (id, sid, email, note) => vcReq(`/clients/${id}/scripts/${sid}/send-record`, { method: "POST", body: JSON.stringify({ ...(email ? { email } : {}), ...(note ? { note } : {}) }) }),
  sendScriptApproval: (id, sid, email, note) => vcReq(`/clients/${id}/scripts/${sid}/send-approval`, { method: "POST", body: JSON.stringify({ ...(email ? { email } : {}), ...(note ? { note } : {}) }) }),
  reviseScript: (id, sid, instruction, provider) => vcReq(`/clients/${id}/scripts/${sid}/revise`, { method: "POST", body: JSON.stringify({ instruction, provider }) }),
  // Duplicates the script's whole set into Spanish as a new set with its own approval.
  translateScript: (id, sid, force) => vcReq(`/clients/${id}/scripts/${sid}/translate`, { method: "POST", body: JSON.stringify({ force: !!force }) }),
  // ---- ads tracker (Meta + Google; hand-entered or synced) ----
  listAds: () => vcReq('/ads'),
  createAd: (cid, payload) => vcReq(`/clients/${cid}/ads`, { method: 'POST', body: JSON.stringify(payload) }),
  updateAd: (cid, adId, payload) => vcReq(`/clients/${cid}/ads/${adId}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteAd: (cid, adId) => vcReq(`/clients/${cid}/ads/${adId}`, { method: 'DELETE' }),
  saveAdAccount: (cid, payload) => vcReq(`/clients/${cid}/ads/account`, { method: 'PUT', body: JSON.stringify(payload) }),
  syncAds: () => vcReq('/ads/sync', { method: 'POST' }),
  // ---- accounts & roles ----
  me: () => vcReq('/me'),
  logout: () => vcReq('/logout', { method: 'POST' }),
  listUsers: () => vcReq('/users'),
  createUser: (payload) => vcReq('/users', { method: 'POST', body: JSON.stringify(payload) }),
  updateUser: (uid, payload) => vcReq(`/users/${uid}`, { method: 'PUT', body: JSON.stringify(payload) }),
  resetUserPassword: (uid, password) => vcReq(`/users/${uid}/password`, { method: 'POST', body: JSON.stringify({ password }) }),
  regenerateUserPassword: (uid, email, sendEmail) => vcReq(`/users/${uid}/regenerate`, { method: 'POST', body: JSON.stringify({ email, sendEmail }) }),
  deleteUser: (uid) => vcReq(`/users/${uid}`, { method: 'DELETE' }),
  impersonateUser: (uid) => vcReq(`/users/${uid}/impersonate`, { method: 'POST' }),
  userAccount: (uid) => vcReq(`/accounts/${uid}`),
  updateUserAccount: (uid, details) => vcReq(`/accounts/${uid}/details`, { method: 'PUT', body: JSON.stringify(details) }),
  addUserNote: (uid, body) => vcReq(`/accounts/${uid}/notes`, { method: 'POST', body: JSON.stringify({ body }) }),
  deleteUserNote: (uid, noteId) => vcReq(`/accounts/${uid}/notes/${noteId}`, { method: 'DELETE' }),
  portalMe: () => vcReq('/portal/me'),
  portalMessages: () => vcReq('/portal/messages'),
  messageRecipients: () => vcReq('/accounts/messages/recipients'),
  sendMessage: (toUserId, message) => vcReq('/accounts/messages', { method: 'POST', body: JSON.stringify({ toUserId, message }) }),
  deleteMessage: (id) => vcReq(`/accounts/messages/${id}`, { method: 'DELETE' }),
  archiveMessages: (ids, archived = true) => vcReq('/accounts/messages/archive', { method: 'POST', body: JSON.stringify({ ids, archived }) }),
  changeMyPassword: (currentPassword, newPassword) => vcReq('/me/password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) }),
  myNotifications: () => vcReq('/me/notifications'),
  dismissNotification: (id) => vcReq(`/me/notifications/${id}/read`, { method: 'POST' }),
  // ---- Support issues (any signed-in account, portal clients included) ----
  supportList: () => vcReq('/support'),
  supportOpenCount: () => vcReq('/support/count'),
  supportGet: (id) => vcReq(`/support/${id}`),
  supportCreate: (t) => vcReq('/support', { method: 'POST', body: JSON.stringify(t) }),
  supportReply: (id, body) => vcReq(`/support/${id}/updates`, { method: 'POST', body: JSON.stringify({ body }) }),
  supportStatus: (id, status) => vcReq(`/support/${id}/status`, { method: 'PUT', body: JSON.stringify({ status }) }),
  getAutoArchive: () => vcReq('/settings/auto-archive'),
  setAutoArchive: (enabled) => vcReq('/settings/auto-archive', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  getDiskUsage: () => vcReq('/settings/disk'),
  // ---- client portal (role='client' accounts; scoped server-side to their one client) ----
  portalSummary: () => vcReq('/portal/summary'),
  portalNeedsApproval: () => vcReq('/portal/needs-approval'),
  portalApprove: (payload) => vcReq('/portal/approve', { method: 'POST', body: JSON.stringify(payload) }),
  portalInProduction: () => vcReq('/portal/in-production'),
  portalEpisodes: () => vcReq('/portal/episodes'),
  portalAvatars: () => vcReq('/portal/avatars'),
  portalAvatarLooks: (avatarId) => vcReq(`/portal/avatars/${encodeURIComponent(avatarId)}/looks`),
  portalSetAvatarLook: (avatarId, heygenAvatarId, imageUrl) => vcReq(`/portal/avatars/${encodeURIComponent(avatarId)}/set-look`, { method: 'POST', body: JSON.stringify({ heygen_avatar_id: heygenAvatarId, image_url: imageUrl || null }) }),
  portalTopics: () => vcReq('/portal/topics'),
  portalAddTopic: (text) => vcReq('/portal/topics', { method: 'POST', body: JSON.stringify({ text }) }),
  portalRequest: (kind, body) => vcReq('/portal/requests', { method: 'POST', body: JSON.stringify({ kind, body }) }),
  portalAccount: () => vcReq('/portal/account'),
  portalOnboarding: () => vcReq('/portal/onboarding'),
  portalSaveContact: (contact) => vcReq('/portal/onboarding/contact', { method: 'PUT', body: JSON.stringify(contact) }),
  portalAddAccount: (a) => vcReq('/portal/onboarding/accounts', { method: 'POST', body: JSON.stringify(a) }),
  portalUpdateAccount: (id, a) => vcReq(`/portal/onboarding/accounts/${id}`, { method: 'PUT', body: JSON.stringify(a) }),
  portalDeleteAccount: (id) => vcReq(`/portal/onboarding/accounts/${id}`, { method: 'DELETE' }),
  portalYoutubeLink: () => vcReq('/portal/onboarding/youtube-link', { method: 'POST', body: JSON.stringify({}) }),
  portalMetaLink: () => vcReq('/portal/onboarding/meta-link', { method: 'POST', body: JSON.stringify({}) }),
  portalChannelLink: (channel) => vcReq(`/portal/onboarding/channel-link/${channel}`, { method: 'POST', body: JSON.stringify({}) }),
  portalContract: () => vcReq('/portal/contract'),
  portalContractPdfUrl: () => `${VC_BASE}/portal/contract/pdf`,
  portalEpisodeAudioUrl: (id) => `${VC_BASE}/portal/episodes/${id}/audio`,
  portalEpisodeVideoUrl: (id) => `${VC_BASE}/portal/episodes/${id}/video`,
  // Record (UGC): the client's own recordings of approved, client-recorded episodes.
  portalRecord: () => vcReq('/portal/record'),
  portalRecordSubmit: (scriptId) => vcReq(`/portal/record/${scriptId}/submit`, { method: 'POST', body: JSON.stringify({}) }),
  portalTakeUrl: (takeId) => `${VC_BASE}/portal/record/take/${takeId}/file`,
};

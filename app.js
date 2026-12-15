import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getDatabase, ref, push, set, get, remove, update, onValue, query, limitToLast } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import * as siteConfig from "./firebase-config.js";
const firebaseConfig = siteConfig.firebaseConfig;
const GIPHY_KEY = String(siteConfig.giphyKey || "").trim();

const $ = (id) => document.getElementById(id);
const NICK_RE = /^[A-Za-z0-9_-]{3,20}$/;
const REACTIONS = [["santa","🎅","Ho ho ho"],["laugh","😂","Funny"],["fire","🔥","Fire"],["clap","👏","Respect"],["wow","😱","No way"],["heart","❤️","Love it"]];
const EMOJIS = "🎅 🎄 🎁 ❄️ ⛄ 🦌 🔔 ⭐ 🍪 🥛 ✨ 🎉 😂 🤣 😅 😎 😱 🤫 😈 👀 🔥 👏 🙌 ❤️ 💚 💙 🙈 🤝 💪 🏆 😇 🥶".split(" ");
const SEND_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 12l16-8-6 16-2.5-6.5z" fill="currentColor"/></svg>';
const MAX_IMG = 190000;        // characters of base64 JPEG kept per photo (~140 KB)
const MAX_GIF_BYTES = 1000000; // uploaded GIF files up to 1 MB keep their animation
const VOICE_MAX_SEC = 60, VOICE_MAX_BYTES = 270000, VOICE_MAX_CHARS = 380000;
const GIF_RE = /^https:\/\/media[0-9]?\.giphy\.com\/media\/[A-Za-z0-9._\/-]+$/;
const PLAY_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" fill="currentColor"/></svg>';
const PAUSE_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z" fill="currentColor"/></svg>';
const FEEDS = {
  dares:   { feed: "dareFeed",   total: "dareTotal",   one: "post",   many: "posts",   empty: "The wall is waiting. Drop the first dare." },
  photos:  { feed: "photoFeed",  total: "photoTotal",  one: "photo",  many: "photos",  empty: "No photos yet. Snap the first festive moment." },
  updates: { feed: "updateFeed", total: "updateTotal", one: "update", many: "updates", empty: "No updates yet. Your moment could be the first." },
};
const configReady = firebaseConfig.apiKey !== "YOUR_API_KEY" &&
  firebaseConfig.projectId !== "YOUR_PROJECT_ID" &&
  firebaseConfig.databaseURL.includes(firebaseConfig.projectId);

let db, uid = null, nickname = null;
const state = { dares: null, photos: null, updates: null, chat: null, replies: {}, reactions: {} };
const cards = { dares: new Map(), photos: new Map(), updates: new Map() };
const openThreads = new Set();
let armed = null, armTimer = null;

/* ---------- helpers ---------- */
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
let toastTimer;
const toast = (message) => {
  $("toast").textContent = message;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 2800);
};
const safeText = (value, max = 500) => String(value ?? "").slice(0, max);
const formatTime = (t) => {
  if (!t) return "just now";
  const d = new Date(t), today = d.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(undefined, today ? {hour:"2-digit", minute:"2-digit"} : {day:"numeric", month:"short", hour:"2-digit", minute:"2-digit"}).format(d);
};
const setConnection = (message, error=false) => {
  $("connectionState").innerHTML = `<i></i> ${message}`;
  $("connectionState").classList.toggle("error", error);
};
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const newKey = (path) => push(ref(db, path)).key;

/* Delete button: first tap arms it, second tap deletes. */
function deleteButton(key, onDelete) {
  const isArmed = armed === key;
  const b = el("button", "delete-btn" + (isArmed ? " armed" : ""), isArmed ? "Tap again to delete" : "Delete");
  b.type = "button";
  b.addEventListener("click", async () => {
    if (armed !== key) {
      armed = key; clearTimeout(armTimer);
      armTimer = setTimeout(() => { armed = null; renderAll(); }, 3000);
      renderAll(); return;
    }
    armed = null; clearTimeout(armTimer);
    b.disabled = true; b.textContent = "Deleting…";
    try { await onDelete(); toast("Deleted."); }
    catch (error) { console.error(error); toast("Couldn't delete. You can only delete your own posts."); renderAll(); }
  });
  return b;
}

/* ---------- emoji popover ---------- */
const pop = el("div", "emoji-pop"); pop.hidden = true; pop.setAttribute("role", "dialog"); pop.setAttribute("aria-label", "Pick an emoji");
document.body.append(pop);
let popAnchor = null;
function openPop(anchor, items, onPick, cols = 8) {
  if (popAnchor === anchor && !pop.hidden) { closePop(); return; }
  pop.replaceChildren(...items.map(([value, label, title]) => {
    const b = el("button", "", label); b.type = "button"; if (title) b.title = title;
    b.addEventListener("click", () => { closePop(); onPick(value); });
    return b;
  }));
  pop.style.gridTemplateColumns = `repeat(${cols}, 38px)`;
  pop.hidden = false; popAnchor = anchor;
  const r = anchor.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
  const vw = document.documentElement.clientWidth;
  const left = Math.max(8, Math.min(r.left, vw - w - 8)) + scrollX;
  const above = r.bottom + h + 10 > innerHeight && r.top > h + 10;
  pop.style.left = left + "px";
  pop.style.top = (above ? r.top - h - 6 : r.bottom + 6) + scrollY + "px";
}
function closePop() { pop.hidden = true; popAnchor = null; }
document.addEventListener("click", (e) => {
  if (!pop.hidden && !pop.contains(e.target) && !(popAnchor && popAnchor.contains(e.target))) closePop();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closePop(); closeLightbox(); closeGif(); } });
addEventListener("resize", closePop);

const emojiItems = EMOJIS.map(e => [e, e]);
function insertEmoji(input, emo) {
  const v = input.value, s = input.selectionStart ?? v.length, e = input.selectionEnd ?? s;
  const max = input.maxLength > 0 ? input.maxLength : 9999;
  if (v.length - (e - s) + emo.length > max) { toast("That's the character limit."); return; }
  input.value = v.slice(0, s) + emo + v.slice(e);
  const caret = s + emo.length;
  input.focus(); input.setSelectionRange(caret, caret);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
function emojiButton(input) {
  const b = el("button", "emoji-btn", "😊"); b.type = "button"; b.setAttribute("aria-label", "Add emoji"); b.title = "Add emoji";
  b.addEventListener("click", () => openPop(b, emojiItems, emo => insertEmoji(input, emo)));
  return b;
}
document.querySelectorAll(".emoji-btn[data-for]").forEach(b =>
  b.addEventListener("click", () => openPop(b, emojiItems, emo => insertEmoji($(b.dataset.for), emo))));

/* ---------- photos: pick, shrink, attach ---------- */
const fileInput = $("photoFile");
let fileTarget = null;
function pickPhoto(onFile, accept = "image/*") { fileTarget = onFile; fileInput.accept = accept; fileInput.value = ""; fileInput.click(); }
fileInput.addEventListener("change", () => { const f = fileInput.files && fileInput.files[0]; if (f && fileTarget) fileTarget(f); });

async function readImage(file) {
  try { return await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch {
    return await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => { resolve(img); setTimeout(() => URL.revokeObjectURL(url), 1000); };
      img.onerror = () => reject(new Error("Couldn't read that image. Try a JPG or PNG."));
      img.src = url;
    });
  }
}
const blobToDataURL = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(new Error("Couldn't read that file.")); r.readAsDataURL(blob);
});
async function compressImage(file) {
  if (!file || !/^image\//.test(file.type)) throw new Error("Please choose an image file (JPG, PNG or WebP).");
  if (file.type === "image/gif") {
    if (file.size > MAX_GIF_BYTES) throw new Error("That GIF is over 1 MB. Try a smaller one, or use GIF search.");
    const data = await blobToDataURL(file);
    let w, h;
    try { const bmp = await createImageBitmap(file); w = bmp.width; h = bmp.height; bmp.close?.(); } catch {}
    if (!data.startsWith("data:image/gif;base64,")) throw new Error("Couldn't read that GIF.");
    return w && h ? { data, w, h } : { data };
  }
  if (file.size > 30e6) throw new Error("That photo is too large. Pick one under 30 MB.");
  const src = await readImage(file);
  const W = src.width, H = src.height;
  for (const [max, q] of [[1280, .8], [1080, .74], [960, .68], [800, .62], [640, .58], [520, .55]]) {
    const s = Math.min(1, max / Math.max(W, H)), w = Math.max(1, Math.round(W * s)), h = Math.max(1, Math.round(H * s));
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); ctx.drawImage(src, 0, 0, w, h);
    const data = c.toDataURL("image/jpeg", q);
    if (data.startsWith("data:image/jpeg;base64,") && data.length <= MAX_IMG) { src.close?.(); return { data, w, h }; }
  }
  throw new Error("Couldn't shrink that photo enough. Try another one.");
}

let activeRecorder = null;
function makeAttachment(previewEl) {
  let current = null, busy = false, rec = null;
  const api = {
    get: () => current,
    busy: () => busy || !!rec,
    recording: () => !!rec,
    clear() { if (rec) stopRec(true); current = null; draw(); },
    async add(file) {
      if (!nickname) { toast("Pick a nickname first."); return; }
      if (rec) stopRec(true);
      busy = true; previewEl.hidden = false;
      previewEl.replaceChildren(el("div", "attach-loading", file.type === "image/gif" ? "Preparing GIF…" : "Preparing photo…"));
      try { current = { kind: "image", ...(await compressImage(file)) }; }
      catch (e) { current = null; toast(e.message || "Couldn't use that file."); }
      busy = false; draw();
    },
    setGif(g) {
      if (!nickname) { toast("Pick a nickname first."); return; }
      if (rec) stopRec(true);
      current = { kind: "gif", url: g.url, title: g.title || "GIF" }; draw();
    },
    async record() {
      if (!nickname) { toast("Pick a nickname first."); return; }
      if (rec) { stopRec(false); return; }
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { toast("Voice notes aren't supported in this browser."); return; }
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
      catch (e) { toast(e && e.name === "NotAllowedError" ? "Microphone blocked. Allow mic access from the address bar and try again." : "Couldn't start the microphone."); return; }
      if (activeRecorder && activeRecorder !== api) activeRecorder.clear();
      const types = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4", "audio/webm"];
      const mime = types.find(t => MediaRecorder.isTypeSupported?.(t)) || "";
      let mr;
      try { mr = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 24000 }); }
      catch { mr = new MediaRecorder(stream); }
      current = null;
      const r = { mr, stream, chunks: [], bytes: 0, start: Date.now(), end: 0, cancelled: false, timer: null };
      rec = r; activeRecorder = api;
      mr.ondataavailable = (e) => { if (e.data && e.data.size) { r.chunks.push(e.data); r.bytes += e.data.size; if (r.bytes > VOICE_MAX_BYTES && rec === r) stopRec(false); } };
      mr.onstop = () => finish(r);
      mr.start(1000);
      r.timer = setInterval(() => { if ((Date.now() - r.start) / 1000 >= VOICE_MAX_SEC) stopRec(false); else drawRec(); }, 250);
      drawRec();
    },
  };
  function stopRec(cancel) {
    const r = rec; if (!r) return;
    r.cancelled = cancel; r.end = Date.now();
    clearInterval(r.timer);
    r.stream.getTracks().forEach(t => t.stop());
    if (r.mr.state !== "inactive") r.mr.stop(); else finish(r);
  }
  async function finish(r) {
    if (rec === r) rec = null;
    if (activeRecorder === api && !rec) activeRecorder = null;
    if (r.cancelled) { draw(); return; }
    const dur = Math.max(1, Math.round(((r.end || Date.now()) - r.start) / 1000));
    if ((r.end || Date.now()) - r.start < 800 || !r.chunks.length) { toast("That was too short. Hold on a little longer."); draw(); return; }
    try {
      const blob = new Blob(r.chunks, { type: r.mr.mimeType || r.chunks[0].type || "audio/webm" });
      const data = await blobToDataURL(blob);
      if (!data.startsWith("data:audio/")) throw new Error("Couldn't save that recording.");
      if (data.length > VOICE_MAX_CHARS) throw new Error("That recording is too long. Keep it under a minute.");
      current = { kind: "voice", data, dur: Math.min(dur, VOICE_MAX_SEC) };
    } catch (e) { current = null; toast(e.message || "Couldn't save that recording."); }
    draw();
  }
  function drawRec() {
    if (!rec) return;
    previewEl.hidden = false;
    let bar = previewEl.querySelector(".rec-bar");
    if (!bar) {
      bar = el("div", "rec-bar");
      const stop = el("button", "rec-stop", "Stop"); stop.type = "button";
      stop.addEventListener("click", () => stopRec(false));
      const cancel = el("button", "rec-cancel", "Cancel"); cancel.type = "button";
      cancel.addEventListener("click", () => stopRec(true));
      bar.append(el("span", "rec-dot"), el("span", "rec-label", "Recording"), el("b", "rec-time", "0:00"), el("span", "rec-max", "/ 1:00"), stop, cancel);
      previewEl.replaceChildren(bar);
    }
    bar.querySelector(".rec-time").textContent = fmtDur((Date.now() - rec.start) / 1000, true);
  }
  function draw() {
    if (!current) { previewEl.hidden = true; previewEl.replaceChildren(); return; }
    previewEl.hidden = false;
    const x = el("button", "attach-remove", "×"); x.type = "button"; x.setAttribute("aria-label", "Remove attachment"); x.title = "Remove";
    x.addEventListener("click", () => api.clear());
    if (current.kind === "voice") {
      const data = current.data, key = "local:" + Math.random().toString(36).slice(2);
      const wrap = el("div", "voice-preview");
      wrap.append(voiceBox(key, async () => data, current.dur), x);
      previewEl.replaceChildren(wrap);
      return;
    }
    const img = el("img"); img.src = current.kind === "gif" ? current.url : current.data;
    img.alt = current.kind === "gif" ? "GIF ready to post" : "Photo ready to post";
    previewEl.replaceChildren(img, x);
  }
  return api;
}
function gifButton(attach) {
  const b = el("button", "emoji-btn gif-btn", "GIF"); b.type = "button"; b.setAttribute("aria-label", "Add a GIF"); b.title = "Add a GIF";
  b.addEventListener("click", () => openGif(attach));
  return b;
}
function micButton(attach) {
  const b = el("button", "emoji-btn mic-btn", "🎤"); b.type = "button"; b.setAttribute("aria-label", "Record a voice note"); b.title = "Record a voice note";
  b.addEventListener("click", () => attach.record());
  return b;
}
function photoButton(attach) {
  const b = el("button", "emoji-btn photo-btn"); b.type = "button"; b.setAttribute("aria-label", "Add photo"); b.title = "Add photo";
  b.textContent = "📷";
  b.addEventListener("click", () => pickPhoto(f => attach.add(f)));
  return b;
}
/* drop or paste an image into a box */
function acceptImages(zone, attach) {
  zone.addEventListener("dragover", e => { if ([...(e.dataTransfer?.types || [])].includes("Files")) { e.preventDefault(); zone.classList.add("dragging"); } });
  zone.addEventListener("dragleave", e => { if (!zone.contains(e.relatedTarget)) zone.classList.remove("dragging"); });
  zone.addEventListener("drop", e => {
    zone.classList.remove("dragging");
    const f = [...(e.dataTransfer?.files || [])].find(f => f.type.startsWith("image/"));
    if (f) { e.preventDefault(); attach.add(f); }
  });
  zone.addEventListener("paste", e => {
    const f = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith("image/"));
    if (f) { e.preventDefault(); attach.add(f); }
  });
}

/* image loading, only when scrolled near */
const imgData = new Map(), mediaLoading = new Map();
function loadNode(path, id, cache) {
  if (cache.has(id)) return Promise.resolve(cache.get(id));
  const key = path + "/" + id;
  if (!mediaLoading.has(key)) {
    mediaLoading.set(key, get(ref(db, key))
      .then(s => { const d = s.val()?.data || null; if (d) cache.set(id, d); return d; })
      .catch(err => { console.error(err); return null; })
      .finally(() => mediaLoading.delete(key)));
  }
  return mediaLoading.get(key);
}
const audioData = new Map();
const loadImage = (id) => loadNode("images", id, imgData);
const loadAudio = (id) => loadNode("audio", id, audioData);

/* voice player: state lives outside the DOM so live updates never interrupt playback */
const players = new Map();
let currentVoice = null;
function fmtDur(sec, floor = false) { const s = Math.max(0, floor ? Math.floor(sec) : Math.round(sec)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; }
function voiceBox(key, getData, dur) {
  const box = el("div", "voice"); box.dataset.v = key; box._dur = Number(dur) || 0;
  const btn = el("button", "voice-play"); btn.type = "button"; btn.setAttribute("aria-label", "Play voice note");
  const track = el("div", "voice-track"); track.append(el("div", "voice-fill"));
  for (let i = 0; i < 28; i++) { const bar = el("i"); bar.style.height = (30 + Math.abs(Math.sin(i * 1.7 + key.length)) * 70) + "%"; track.append(bar); }
  box.append(btn, track, el("span", "voice-time", fmtDur(box._dur)), el("span", "voice-ico", "🎤"));
  btn.addEventListener("click", () => togglePlay(key, getData));
  track.addEventListener("click", (e) => {
    const a = players.get(key)?.audio; if (!a) return;
    const d = (isFinite(a.duration) && a.duration) || box._dur; if (!d) return;
    const r = track.getBoundingClientRect(); a.currentTime = Math.max(0, Math.min(d, (e.clientX - r.left) / r.width * d)); syncVoices(key);
  });
  syncVoice(box);
  return box;
}
async function togglePlay(key, getData) {
  let p = players.get(key);
  if (!p) {
    p = { audio: null, loading: true }; players.set(key, p); syncVoices(key);
    const data = await getData();
    if (!data) { players.delete(key); syncVoices(key); toast("Couldn't load that voice note."); return; }
    const a = new Audio(data); p.audio = a; p.loading = false;
    ["timeupdate", "play", "pause", "loadedmetadata"].forEach(ev => a.addEventListener(ev, () => syncVoices(key)));
    a.addEventListener("ended", () => { a.currentTime = 0; syncVoices(key); });
  }
  if (p.loading) return;
  const a = p.audio;
  if (a.paused) {
    if (currentVoice && currentVoice !== key) players.get(currentVoice)?.audio?.pause();
    currentVoice = key;
    try { await a.play(); } catch (e) { console.error(e); toast("This browser can't play that voice note."); }
  } else a.pause();
}
function syncVoices(key) { document.querySelectorAll(".voice").forEach(b => { if (b.dataset.v === key) syncVoice(b); }); }
function syncVoice(box) {
  const p = players.get(box.dataset.v), a = p?.audio, playing = !!(a && !a.paused);
  box.classList.toggle("playing", playing); box.classList.toggle("loading", !!p?.loading);
  const btn = box.querySelector(".voice-play");
  btn.innerHTML = p?.loading ? '<span class="spin" aria-hidden="true"></span>' : playing ? PAUSE_SVG : PLAY_SVG;
  btn.setAttribute("aria-label", playing ? "Pause voice note" : "Play voice note");
  const d = (a && isFinite(a.duration) && a.duration) || box._dur || 0, c = a ? a.currentTime : 0;
  box.querySelector(".voice-fill").style.width = d ? Math.min(100, c / d * 100) + "%" : "0";
  box.querySelector(".voice-time").textContent = a && (playing || c > 0) ? fmtDur(c, true) : fmtDur(d);
}

/* all media for a post or reply */
function mediaNodes(item, size) {
  const out = [];
  if (typeof item.img === "string") out.push(mediaBox(item.img, size));
  if (typeof item.gif === "string" && GIF_RE.test(item.gif)) out.push(gifBox(item.gif, size));
  if (typeof item.voice === "string") out.push(voiceBox("db:" + item.voice, () => loadAudio(item.voice), item.dur));
  return out;
}
function gifBox(url, size) {
  const box = el("button", "media gif-media " + (size || "")); box.type = "button"; box.setAttribute("aria-label", "Open GIF full size");
  const im = el("img"); im.alt = "GIF"; im.loading = "lazy"; im.decoding = "async"; im.src = url;
  box.append(im, el("span", "gif-tag", "GIF"));
  box.addEventListener("click", () => openLightbox(url));
  return box;
}
const imgObserver = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) { imgObserver.unobserve(e.target); fillMedia(e.target); }
}, { rootMargin: "500px 0px" });
function showImage(box, data) {
  const im = el("img"); im.alt = "Shared photo"; im.decoding = "async"; im.src = data;
  box.classList.remove("loading", "missing"); box.replaceChildren(im);
}
async function fillMedia(box) {
  const data = await loadImage(box.dataset.img);
  if (data) showImage(box, data);
  else { box.classList.remove("loading"); box.classList.add("missing"); box.textContent = "Photo unavailable"; }
}
function mediaBox(id, cls = "") {
  const box = el("button", "media " + cls); box.type = "button"; box.dataset.img = id;
  box.setAttribute("aria-label", "Open photo full size");
  if (imgData.has(id)) showImage(box, imgData.get(id));
  else { box.classList.add("loading"); imgObserver.observe(box); }
  box.addEventListener("click", () => { const im = box.querySelector("img"); if (im) openLightbox(im.src); });
  return box;
}
function openLightbox(src) { $("lightboxImg").src = src; $("lightbox").hidden = false; document.body.classList.add("lb-open"); }
function closeLightbox() { if ($("lightbox").hidden) return; $("lightbox").hidden = true; $("lightboxImg").removeAttribute("src"); document.body.classList.remove("lb-open"); }
$("lightbox").addEventListener("click", closeLightbox);

/* write a post (or reply) together with its photo in one step */
async function savePost(path, fields, attach, postId) {
  const id = newKey(path);
  const now = Date.now();
  const post = { ...fields, uid, alias: nickname, createdAt: now };
  const changes = {};
  const m = attach && attach.get();
  if (m && m.kind === "image") {
    const imgId = newKey("images");
    const node = { data: m.data, uid, createdAt: now, post: postId || id };
    if (m.w && m.h) { node.w = m.w; node.h = m.h; }
    changes[`images/${imgId}`] = node;
    post.img = imgId;
  } else if (m && m.kind === "voice") {
    const vId = newKey("audio");
    changes[`audio/${vId}`] = { data: m.data, dur: m.dur, uid, createdAt: now, post: postId || id };
    post.voice = vId; post.dur = m.dur;
  } else if (m && m.kind === "gif") {
    post.gif = m.url;
  }
  changes[`${path}/${id}`] = post;
  await update(ref(db), changes);
}

/* ---------- reactions ---------- */
async function toggleReaction(postId, key) {
  if (!db || !uid) { toast("Connect Firebase first. See the README setup guide."); return; }
  const on = !!state.reactions?.[postId]?.[key]?.[uid];
  try { await set(ref(db, `reactions/${postId}/${key}/${uid}`), on ? null : true); }
  catch (error) { console.error(error); toast("Couldn't react. Check the database rules."); }
}
function reactionRow(postId) {
  const wrap = el("div", "reacts");
  const data = state.reactions?.[postId] || {};
  for (const [key, emo, title] of REACTIONS) {
    const n = Object.keys(data[key] || {}).length;
    if (!n) continue;
    const on = !!(uid && data[key][uid]);
    const b = el("button", "react-chip" + (on ? " on" : ""));
    b.type = "button"; b.title = on ? "Remove your reaction" : title;
    b.setAttribute("aria-pressed", String(on));
    b.append(el("span", "", emo), el("b", "", String(n)));
    b.addEventListener("click", () => toggleReaction(postId, key));
    wrap.append(b);
  }
  const add = el("button", "add-react"); add.type = "button"; add.setAttribute("aria-label", "Add a reaction"); add.title = "React";
  add.innerHTML = '<span aria-hidden="true">😊</span><span aria-hidden="true">+</span>';
  add.addEventListener("click", () => openPop(add, REACTIONS.map(([k, e, t]) => [k, e, t]), key => toggleReaction(postId, key), 6));
  wrap.append(add);
  return wrap;
}

/* ---------- replies ---------- */
async function sendReply(postId, text, attach) {
  if (!db || !uid) { toast("Connect Firebase first. See the README setup guide."); return false; }
  if (!nickname) { toast("Pick a nickname first."); $("nickInput").focus(); return false; }
  if (attach.busy()) { toast(attach.recording() ? "Stop the recording first." : "Hold on, the photo is still being prepared."); return false; }
  if (!text && !attach.get()) return false;
  try {
    const fields = text ? { text: text.slice(0, 300) } : {};
    await savePost(`replies/${postId}`, fields, attach, postId);
    attach.clear();
    return true;
  } catch (error) { console.error(error); toast("Could not send reply. Check database rules."); return false; }
}
function replyRow(postId, rid, r) {
  const mine = uid && r.uid === uid;
  const name = safeText(r.alias || "Anonymous", 40);
  const row = el("div", "reply" + (mine ? " mine" : ""));
  const box = el("div", "reply-body");
  const head = el("div", "reply-head");
  const who = el("strong", "", name);
  if (mine) who.append(el("em", "you-tag", "You"));
  head.append(who, el("span", "", formatTime(r.createdAt)));
  box.append(head);
  if (r.text) box.append(el("p", "", safeText(r.text, 300)));
  box.append(...mediaNodes(r, "small"));
  if (mine) box.append(deleteButton(`reply:${postId}:${rid}`, () => {
    const ch = { [`replies/${postId}/${rid}`]: null };
    if (typeof r.img === "string") ch[`images/${r.img}`] = null;
    if (typeof r.voice === "string") ch[`audio/${r.voice}`] = null;
    return update(ref(db), ch);
  }));
  row.append(el("span", "reply-avatar", name.charAt(0).toUpperCase()), box);
  return row;
}

/* ---------- posts (kept in place so reply boxes keep their text) ---------- */
function buildCard(id) {
  const card = el("article", "feed-card");
  const meta = el("div", "card-meta"), who = el("strong"), time = el("span");
  meta.append(who, time);
  const body = el("p");
  const mediaSlot = el("div", "media-slot");
  const actions = el("div", "card-actions");
  const thread = el("div", "thread"); thread.hidden = true;
  const list = el("div", "replies");
  const preview = el("div", "attach-preview small"); preview.hidden = true;
  const attach = makeAttachment(preview);
  const form = el("form", "reply-form");
  const input = el("input"); input.maxLength = 300; input.autocomplete = "off"; input.setAttribute("aria-label", "Write a reply");
  const send = el("button", "send-btn small"); send.type = "submit"; send.setAttribute("aria-label", "Send reply"); send.innerHTML = SEND_SVG;
  const tools = el("div", "reply-tools");
  tools.append(emojiButton(input), photoButton(attach), gifButton(attach), micButton(attach));
  form.append(tools, input, send);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text && !attach.get()) return;
    send.disabled = true;
    if (await sendReply(id, text, attach)) input.value = "";
    send.disabled = !nickname; input.focus();
  });
  acceptImages(thread, attach);
  thread.append(list, preview, form);
  card.append(meta, body, mediaSlot, actions, thread);
  card._parts = { who, time, body, mediaSlot, actions, thread, list, input, img: null };
  lockWithin(form, !nickname);
  return card;
}
function updateCard(kind, card, id, item) {
  const p = card._parts, mine = !!(uid && item.uid === uid);
  card.classList.toggle("mine", mine);
  p.who.textContent = safeText(item.alias || "Anonymous", 40);
  if (mine) p.who.append(el("em", "you-tag", "You"));
  p.time.textContent = formatTime(item.createdAt);
  p.body.textContent = safeText(item.text);
  p.body.hidden = !item.text;
  const img = typeof item.img === "string" ? item.img : null;
  const sig = `${img}|${item.gif || ""}|${item.voice || ""}`;
  card.classList.toggle("has-photo", !!(img || item.gif));
  if (p.img !== sig) { p.img = sig; p.mediaSlot.replaceChildren(...mediaNodes(item, kind === "photos" ? "large" : "")); }

  const replies = Object.entries(state.replies?.[id] || {}).sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
  const open = openThreads.has(id);
  const rb = el("button", "reply-btn" + (open ? " open" : ""), replies.length ? `💬 ${plural(replies.length, "reply", "replies")}` : "💬 Reply");
  rb.type = "button"; rb.setAttribute("aria-expanded", String(open));
  rb.addEventListener("click", () => {
    if (openThreads.has(id)) openThreads.delete(id); else openThreads.add(id);
    renderAll();
    if (openThreads.has(id) && nickname) p.input.focus();
  });
  const acts = [reactionRow(id), rb];
  if (mine) acts.push(deleteButton(`${kind}:${id}`, () => {
    const ch = { [`${kind}/${id}`]: null, [`replies/${id}`]: null, [`reactions/${id}`]: null };
    if (img) ch[`images/${img}`] = null;
    if (typeof item.voice === "string") ch[`audio/${item.voice}`] = null;
    for (const [, r] of replies) {
      if (typeof r.img === "string") ch[`images/${r.img}`] = null;
      if (typeof r.voice === "string") ch[`audio/${r.voice}`] = null;
    }
    return update(ref(db), ch);
  }));
  p.actions.replaceChildren(...acts);

  p.thread.hidden = !open;
  if (open) {
    p.list.replaceChildren(...(replies.length
      ? replies.map(([rid, r]) => replyRow(id, rid, r))
      : [el("div", "reply-empty", "No replies yet. Be the first!")]));
  }
  p.input.placeholder = nickname ? `Reply as ${nickname}…` : "Pick a nickname to reply…";
}
function renderFeed(kind) {
  const cfg = FEEDS[kind], feed = $(cfg.feed), map = cards[kind];
  const entries = Object.entries(state[kind] || {}).sort((a, b) => (b[1].createdAt || 0) - (a[1].createdAt || 0));
  $(cfg.total).textContent = plural(entries.length, cfg.one, cfg.many);
  if (!entries.length) {
    for (const [id] of map) openThreads.delete(id);
    map.clear();
    feed.innerHTML = `<div class="empty-state">${cfg.empty}</div>`;
    return;
  }
  feed.querySelectorAll(".empty-state").forEach(n => n.remove());
  const keep = new Set(entries.map(([id]) => id));
  for (const [id, c] of map) if (!keep.has(id)) { c.remove(); map.delete(id); openThreads.delete(id); }
  entries.forEach(([id, item], i) => {
    let c = map.get(id);
    if (!c) { c = buildCard(id); map.set(id, c); }
    updateCard(kind, c, id, item);
    if (feed.children[i] !== c) feed.insertBefore(c, feed.children[i] || null);
  });
}

function renderChat() {
  const feed = $("chatFeed");
  const entries = Object.entries(state.chat || {}).sort((a,b)=>(a[1].createdAt||0)-(b[1].createdAt||0));
  $("chatTotal").textContent = plural(entries.length, "message", "messages");
  if (!entries.length) { feed.innerHTML = '<div class="empty-state">No messages yet. Break the ice.</div>'; return; }
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
  feed.replaceChildren(...entries.map(([id, item]) => {
    const mine = uid && item.uid === uid;
    const bubble = el("div", "chat-bubble" + (mine ? " mine" : ""));
    const name = el("div", "chat-name", safeText(item.alias || "Anonymous", 40) + (mine ? " · You" : ""));
    const body = el("p", "", safeText(item.text));
    const foot = el("div", "chat-time");
    if (mine) foot.append(deleteButton(`chat:${id}`, () => remove(ref(db, `chat/${id}`))));
    foot.append(el("span", "", formatTime(item.createdAt)));
    bubble.append(name, body, foot);
    return bubble;
  }));
  if (nearBottom || entries.length < 8) feed.scrollTop = feed.scrollHeight;
}

function renderAll() { renderFeed("dares"); renderFeed("photos"); renderFeed("updates"); renderChat(); }

/* ---------- nickname & locking ---------- */
const MAIN_INPUTS = ["dareInput", "updateInput", "chatInput", "photoCaption"];
function lockEl(e, locked) {
  e.disabled = locked;
  if (MAIN_INPUTS.includes(e.id)) {
    e.dataset.placeholder ??= e.placeholder;
    e.placeholder = locked ? "Pick a nickname above to start posting…" : e.dataset.placeholder;
  }
}
function lockWithin(root, locked) { root.querySelectorAll("input, textarea, button").forEach(e => lockEl(e, locked)); }
function setLocked(locked) {
  document.body.classList.toggle("no-nick", locked);
  ["dareForm", "photoForm", "updateForm", "chatForm"].forEach(id => lockWithin($(id), locked));
  document.querySelectorAll(".reply-form").forEach(f => lockWithin(f, locked));
}

const setNickHint = (message, error=false) => { $("nickHint").textContent = message; $("nickHint").classList.toggle("error", error); };
const showNickForm = (editing=false) => {
  $("nickForm").hidden = false; $("nickDisplay").hidden = true; $("nickCancel").hidden = !editing;
  $("nickTitle").textContent = editing ? "Change your nickname" : "Pick your nickname";
  setNickHint("3–20 characters: letters, numbers, _ or -");
  if (editing) { $("nickInput").value = nickname; $("nickInput").focus(); $("nickInput").select(); }
};
const showNickDisplay = () => {
  $("nickForm").hidden = true; $("nickDisplay").hidden = false;
  $("nickName").textContent = nickname; $("nickAvatar").textContent = nickname.charAt(0).toUpperCase();
};

$("nickForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("nickInput").value.trim();
  if (!NICK_RE.test(name)) { setNickHint("Use 3–20 letters, numbers, _ or - (no spaces).", true); return; }
  if (!db || !uid) { toast("Connect Firebase first. See the README setup guide."); return; }
  if (name === nickname) { showNickDisplay(); return; }
  const newK = name.toLowerCase(), oldK = nickname ? nickname.toLowerCase() : null;
  const changes = { [`users/${uid}/nickname`]: name };
  if (newK !== oldK) { changes[`nicknames/${newK}`] = uid; if (oldK) changes[`nicknames/${oldK}`] = null; }
  $("nickSave").disabled = true; setNickHint("Saving…");
  try { await update(ref(db), changes); toast(`You're posting as ${name}.`); }
  catch (error) {
    console.error(error);
    const denied = /permission/i.test(`${error.code} ${error.message}`);
    setNickHint(denied ? "That nickname is already taken. Try another." : "Couldn't save. Check your Firebase rules.", true);
  } finally { $("nickSave").disabled = false; }
});
$("nickChange").addEventListener("click", () => showNickForm(true));
$("nickCancel").addEventListener("click", () => { if (nickname) showNickDisplay(); });
$("nickInput").addEventListener("input", () => setNickHint("3–20 characters: letters, numbers, _ or -"));

/* ---------- GIF picker (GIPHY search + upload your own) ---------- */
let gifTarget = null, gifTimer = null, gifSeq = 0;
const gifCache = new Map();
function openGif(attach) {
  if (!nickname) { toast("Pick a nickname first."); return; }
  closePop();
  gifTarget = attach;
  $("gifModal").hidden = false; document.body.classList.add("lb-open");
  $("gifSearch").value = ""; runGif("");
  setTimeout(() => $("gifSearch").focus(), 60);
}
function closeGif() {
  if ($("gifModal").hidden) return;
  $("gifModal").hidden = true; document.body.classList.remove("lb-open"); gifTarget = null;
}
async function runGif(q) {
  const grid = $("gifGrid"), seq = ++gifSeq;
  if (!GIPHY_KEY) {
    grid.replaceChildren(el("div", "gif-note", "GIF search isn't switched on yet. The site owner can add a free GIPHY key in firebase-config.js. You can still upload your own GIF below."));
    $("gifSearch").disabled = true; return;
  }
  $("gifSearch").disabled = false;
  const term = q.trim() || "christmas";
  if (!gifCache.has(term)) grid.replaceChildren(el("div", "gif-note", "Loading GIFs…"));
  try {
    let list = gifCache.get(term);
    if (!list) {
      const url = `https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(GIPHY_KEY)}&q=${encodeURIComponent(term)}&limit=24&rating=pg&lang=en`;
      const r = await fetch(url);
      if (r.status === 429) throw new Error("limit");
      if (!r.ok) throw new Error("http");
      const j = await r.json();
      list = (j.data || []).map(g => ({
        thumb: g.images?.fixed_width_small?.url || g.images?.fixed_height_small?.url || "",
        url: String(g.images?.fixed_height?.url || "").split("?")[0],
        title: g.title || "GIF",
      })).filter(g => g.thumb && GIF_RE.test(g.url));
      gifCache.set(term, list);
    }
    if (seq !== gifSeq) return;
    if (!list.length) { grid.replaceChildren(el("div", "gif-note", "No GIFs found. Try another word.")); return; }
    grid.replaceChildren(...list.map(g => {
      const b = el("button", "gif-item"); b.type = "button"; b.title = g.title;
      const im = el("img"); im.loading = "lazy"; im.alt = g.title; im.src = g.thumb;
      b.append(im);
      b.addEventListener("click", () => { const t = gifTarget; closeGif(); t?.setGif({ url: g.url, title: g.title }); });
      return b;
    }));
  } catch (e) {
    if (seq !== gifSeq) return;
    grid.replaceChildren(el("div", "gif-note", e.message === "limit"
      ? "GIF search is busy right now (hourly limit reached). Try again later, or upload your own GIF."
      : "Couldn't load GIFs. Check your connection, or upload your own GIF."));
  }
}
$("gifSearch").addEventListener("input", e => { clearTimeout(gifTimer); gifTimer = setTimeout(() => runGif(e.target.value), 650); });
$("gifClose").addEventListener("click", closeGif);
$("gifModal").addEventListener("click", e => { if (e.target === $("gifModal")) closeGif(); });
$("gifUpload").addEventListener("click", () => { const t = gifTarget; closeGif(); if (t) pickPhoto(f => t.add(f), "image/gif"); });

/* ---------- posting ---------- */
const dareAttach = makeAttachment($("darePreview"));
const updateAttach = makeAttachment($("updatePreview"));
const photoAttach = makeAttachment($("photoPreview"));
document.querySelectorAll("[data-attach]").forEach(b => {
  const a = { dare: dareAttach, update: updateAttach, photo: photoAttach }[b.dataset.attach];
  const kind = b.dataset.kind || "photo";
  b.addEventListener("click", () => kind === "gif" ? openGif(a) : kind === "voice" ? a.record() : pickPhoto(f => a.add(f)));
});
acceptImages($("dareForm"), dareAttach);
acceptImages($("updateForm"), updateAttach);
acceptImages($("photoForm"), photoAttach);
// the big "Add a photo" area hides once a photo is attached
new MutationObserver(() => { $("photoDrop").hidden = !$("photoPreview").hidden; })
  .observe($("photoPreview"), { attributes: true, attributeFilter: ["hidden"] });

async function submit(path, textValue, attach, { textRequired = true, photoRequired = false } = {}) {
  const text = textValue.trim();
  const media = attach && attach.get();
  if (attach && attach.busy()) { toast(attach.recording() ? "Stop the recording first." : "Hold on, the photo is still being prepared."); return false; }
  if (photoRequired && !(media && (media.kind === "image" || media.kind === "gif"))) { toast("Choose a photo or GIF first."); return false; }
  if (!text && (textRequired || !media)) { if (media) toast("Add a few words to go with it."); return false; }
  if (!db || !uid) { toast("Connect Firebase first. See the README setup guide."); return false; }
  if (!nickname) { toast("Pick a nickname first."); $("nickInput").focus(); return false; }
  try {
    if (attach) await savePost(path, text ? { text } : {}, attach);
    else await push(ref(db, path), { text, uid, alias: nickname, createdAt: Date.now() });
    attach?.clear();
    toast(path === "chat" ? "Sent." : "Posted. Others can react and reply. ✨");
    return true;
  } catch (error) { console.error(error); toast("Could not send. Check Firebase setup and database rules."); return false; }
}

document.querySelectorAll(".tab").forEach(tab => tab.addEventListener("click", () => {
  closePop();
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t === tab));
  document.querySelectorAll(".panel").forEach(p => p.classList.toggle("active", p.id === tab.dataset.panel));
}));
$("dareInput").addEventListener("input", e => $("dareCount").textContent = `${e.target.value.length} / 350`);
$("updateInput").addEventListener("input", e => $("updateCount").textContent = `${e.target.value.length} / 300`);
$("photoCaption").addEventListener("input", e => $("photoCount").textContent = `${e.target.value.length} / 300`);
$("dareForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (await submit("dares", $("dareInput").value, dareAttach, { textRequired: false })) { $("dareInput").value = ""; $("dareCount").textContent = "0 / 350"; }
});
$("photoForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (await submit("photos", $("photoCaption").value, photoAttach, { textRequired: false, photoRequired: true })) { $("photoCaption").value = ""; $("photoCount").textContent = "0 / 300"; }
});
$("updateForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (await submit("updates", $("updateInput").value, updateAttach, { textRequired: false })) { $("updateInput").value = ""; $("updateCount").textContent = "0 / 300"; }
});
$("chatForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (await submit("chat", $("chatInput").value, null)) $("chatInput").value = "";
});

/* ---------- start ---------- */
setLocked(true);
showNickForm(false);

if (!configReady) {
  setConnection("Firebase setup required", true);
  toast("Add your Firebase settings to firebase-config.js");
} else {
  try {
    const app = initializeApp(firebaseConfig);
    const auth = getAuth(app);
    db = getDatabase(app);
    let started = false;
    onAuthStateChanged(auth, user => {
      if (!user || started) return;
      started = true;
      uid = user.uid;
      setConnection("Connected · Live");
      onValue(ref(db, `users/${uid}/nickname`), snap => {
        nickname = snap.val();
        if (nickname) { showNickDisplay(); setLocked(false); } else { showNickForm(false); setLocked(true); }
        renderAll();
      });
      const watch = (path, q) => onValue(q, snap => { state[path] = snap.val() || (path === "replies" || path === "reactions" ? {} : null); renderAll(); });
      watch("dares", query(ref(db, "dares"), limitToLast(60)));
      watch("photos", query(ref(db, "photos"), limitToLast(60)));
      watch("updates", query(ref(db, "updates"), limitToLast(60)));
      watch("chat", query(ref(db, "chat"), limitToLast(100)));
      watch("replies", ref(db, "replies"));
      watch("reactions", ref(db, "reactions"));
    });
    signInAnonymously(auth).catch(error => {
      console.error(error); setConnection("Sign-in failed", true); toast("Enable Anonymous sign-in in Firebase Authentication.");
    });
  } catch (error) {
    console.error(error); setConnection("Configuration error", true);
  }
}

/* ---------- decor ---------- */
(() => {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fall = $("snowfall");
  const n = reduce ? 0 : (innerWidth < 640 ? 28 : 55);
  const r = (a, b) => a + Math.random() * (b - a);
  for (let i = 0; i < n; i++) {
    const f = document.createElement("span"); f.className = "flake";
    const star = Math.random() < .18;
    f.style.cssText = `--x:${r(0,100)}%;--d:${r(star?14:9, star?24:20)}s;--delay:${-r(0,24)}s`;
    const k = document.createElement("i");
    if (star) { k.className = "star"; k.textContent = "❄"; k.style.cssText = `--s:${r(10,17)}px;--w:${r(3,6)}s;opacity:${r(.35,.7)}`; }
    else k.style.cssText = `--s:${r(2,6)}px;--o:${r(.35,.9)};--b:${r(0,1.2)}px;--w:${r(2.5,5)}s`;
    f.append(k); fall.append(f);
  }

  const box = $("lights"), wire = $("lightWire");
  const colors = ["#e5484d", "#f2c46d", "#2bb673", "#6fa0f2"];
  let lastW = 0;
  const draw = () => {
    const w = box.clientWidth; if (!w || w === lastW) return; lastW = w;
    const spans = Math.max(2, Math.round(w / 300)), seg = w / spans;
    const y = x => 8 + 26 * Math.sin(Math.PI * ((x % seg) / seg));
    let d = "M0 " + y(0);
    for (let x = 6; x <= w; x += 6) d += ` L${x.toFixed(1)} ${y(x).toFixed(1)}`;
    wire.innerHTML = `<path d="${d}" fill="none" stroke="#3a4660" stroke-width="1.5"/>`;
    box.querySelectorAll(".bulb").forEach(b => b.remove());
    const count = Math.round(w / 46);
    for (let i = 1; i < count; i++) {
      const x = i * w / count, b = document.createElement("span"); b.className = "bulb";
      b.style.cssText = `left:${x}px;top:${y(x) + 2}px;--c:${colors[i % 4]};--t:${(1.2 + Math.random() * 1.6).toFixed(2)}s;--d:${(-Math.random() * 3).toFixed(2)}s`;
      box.append(b);
    }
  };
  const lightsObs = new ResizeObserver(draw); lightsObs.observe(box); draw();
})();

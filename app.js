import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getDatabase, ref, push, set, get, remove, update, onValue, query, limitToLast, onDisconnect, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import * as siteConfig from "./firebase-config.js";
const firebaseConfig = siteConfig.firebaseConfig;
const GIPHY_KEY = String(siteConfig.giphyKey || "").trim();
const TEAM_SIZE = Math.max(1, Number(siteConfig.teamSize) || 65); // shown as "X of 65 joined"; never a limit

const $ = (id) => document.getElementById(id);
const NICK_HINT = "2–20 characters. Letters, numbers, spaces and emojis welcome 🎅";
const cleanNick = (v) => String(v || "").normalize("NFC").replace(/\s+/g, " ").trim();
function nickProblem(n) {
  const len = [...n].length;
  if (len < 2) return "Use at least 2 characters.";
  if (len > 20) return "Keep it to 20 characters or fewer.";
  if (/[.#$\[\]\/\\\u0000-\u001f\u007f]/.test(n)) return "Please avoid these characters: . # $ [ ] /";
  if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(n)) return "Add at least one letter, number or emoji.";
  return "";
}
const firstChar = (s) => ([...String(s || "?").trim()][0] || "?").toUpperCase();
const REACTIONS = [["santa","🎅","Ho ho ho"],["laugh","😂","Funny"],["fire","🔥","Fire"],["clap","👏","Respect"],["wow","😱","No way"],["heart","❤️","Love it"]];
const EMOJIS = "🎅 🎄 🎁 ❄️ ⛄ 🦌 🔔 ⭐ 🍪 🥛 ✨ 🎉 😂 🤣 😅 😎 😱 🤫 😈 👀 🔥 👏 🙌 ❤️ 💚 💙 🙈 🤝 💪 🏆 😇 🥶".split(" ");
const SEND_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 12l16-8-6 16-2.5-6.5z" fill="currentColor"/></svg>';
const MAX_IMG = 190000;        // characters of base64 JPEG kept per photo (~140 KB)
const MAX_GIF_BYTES = 1000000;
const MAX_VISUALS = 4;          // photos + GIFs per post, alongside one voice note // uploaded GIF files up to 1 MB keep their animation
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
const state = { dares: null, photos: null, updates: null, chat: null, replies: {}, reactions: {}, proofs: {} };
const openProofs = new Set();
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
  pop.className = "emoji-pop"; pop.setAttribute("aria-label", "Pick an emoji");
  pop.replaceChildren(...items.map(([value, label, title]) => {
    const b = el("button", "", label); b.type = "button"; if (title) b.title = title;
    b.addEventListener("click", () => { closePop(); onPick(value); });
    return b;
  }));
  pop.style.gridTemplateColumns = `repeat(${cols}, 38px)`;
  placePop(anchor);
}
function openListPop(anchor, nodes, label) {
  if (popAnchor === anchor && !pop.hidden) { closePop(); return; }
  pop.className = "emoji-pop list-pop"; pop.setAttribute("aria-label", label);
  pop.style.gridTemplateColumns = "";
  pop.replaceChildren(...nodes);
  placePop(anchor);
}
function placePop(anchor) {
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
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!pop.hidden) { closePop(); return; }
  if (!$("lightbox").hidden) { closeLightbox(); return; }
  if (!$("gifModal").hidden) { closeGif(); return; }
  if (!$("profileModal").hidden) { closeProfile(); return; }
  closeDm();
});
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
function pickPhoto(onFile, accept = "image/*", multiple = false) {
  fileTarget = onFile; fileInput.accept = accept; fileInput.multiple = multiple; fileInput.value = ""; fileInput.click();
}
fileInput.addEventListener("change", () => {
  const files = [...(fileInput.files || [])];
  if (!fileTarget || !files.length) return;
  for (const f of (fileInput.multiple ? files : files.slice(0, 1))) fileTarget(f);
});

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

/* ---------- voice changer: effects run live while recording, so only the disguised voice is saved ---------- */
const VOICE_FX = [
  { id: "cat",   icon: "🐱", name: "Cat" },
  { id: "mouse", icon: "🐭", name: "Mouse" },
  { id: "lion",  icon: "🦁", name: "Lion" },
  { id: "robot", icon: "🤖", name: "Robot" },
  { id: "orig",  icon: "🎙️", name: "Original" },
];
const fxById = (id) => VOICE_FX.find(f => f.id === id);
let preferredFx = "cat";
try { const saved = localStorage.getItem("ss-voice-fx"); if (fxById(saved)) preferredFx = saved; } catch {}

/* Delay-line pitch shifter (after Chris Wilson's "Jungle"): factor = 1 + 0.5*m going up, 1 - 0.5*m going down */
function pitchShifter(ctx, up, m) {
  const BUF = 0.1, FADE = 0.05, rate = ctx.sampleRate, n = Math.round(BUF * rate);
  const ramp = ctx.createBuffer(1, n, rate), fade = ctx.createBuffer(1, n, rate);
  const rp = ramp.getChannelData(0), fp = fade.getChannelData(0), fl = Math.round(FADE * rate);
  for (let i = 0; i < n; i++) {
    rp[i] = up ? (n - i) / n : i / n;
    fp[i] = i < fl ? Math.sqrt(i / fl) : i >= n - fl ? Math.sqrt(1 - (i - (n - fl)) / fl) : 1;
  }
  const input = ctx.createGain(), output = ctx.createGain();
  const t = ctx.currentTime + 0.05, sources = [];
  for (const offset of [0, BUF - FADE]) {
    const mod = ctx.createBufferSource(); mod.buffer = ramp; mod.loop = true;
    const depth = ctx.createGain(); depth.gain.value = 0.5 * BUF * m;
    const delay = ctx.createDelay(1);
    const f = ctx.createBufferSource(); f.buffer = fade; f.loop = true;
    const mix = ctx.createGain(); mix.gain.value = 0;
    mod.connect(depth); depth.connect(delay.delayTime); f.connect(mix.gain);
    input.connect(delay); delay.connect(mix); mix.connect(output);
    mod.start(t + offset); f.start(t + offset); sources.push(mod, f);
  }
  return { input, output, sources };
}
function voiceChain(ctx, src, fx) {
  const out = ctx.createDynamicsCompressor();
  out.threshold.value = -20; out.ratio.value = 4;
  const gain = ctx.createGain(); gain.gain.value = 1.15; out.connect(gain);
  const link = (...nodes) => nodes.reduce((a, b) => (a.connect(b.input || b), b.output || b));
  if (fx === "orig") { src.connect(out); return gain; }
  if (fx === "cat" || fx === "mouse") {
    const ps = pitchShifter(ctx, true, fx === "cat" ? 1.1 : 2);      // cat ≈ ×1.55, mouse ×2
    const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = fx === "cat" ? 180 : 380;
    const shelf = ctx.createBiquadFilter(); shelf.type = "highshelf"; shelf.frequency.value = 3000; shelf.gain.value = fx === "cat" ? 4 : 6;
    link(src, ps, hp, shelf, out);
    return gain;
  }
  if (fx === "lion") {
    const ps = pitchShifter(ctx, false, 0.85);                        // ×0.58, deep
    const shaper = ctx.createWaveShaper(), k = 14, curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; curve[i] = (1 + k) * x / (1 + k * Math.abs(x)); }
    shaper.curve = curve; shaper.oversample = "2x";
    const low = ctx.createBiquadFilter(); low.type = "lowshelf"; low.frequency.value = 220; low.gain.value = 7;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 2600;
    const trem = ctx.createGain(); trem.gain.value = 0.8;             // growl tremolo
    const lfo = ctx.createOscillator(), depth = ctx.createGain(); lfo.frequency.value = 24; depth.gain.value = 0.25;
    lfo.connect(depth); depth.connect(trem.gain); lfo.start();
    const pre = ctx.createGain(); pre.gain.value = 0.7;
    link(src, ps, pre, shaper, low, lp, trem, out);
    return gain;
  }
  // robot: ring modulation plus a slight pitch drop
  const ps = pitchShifter(ctx, false, 0.3);
  const ring = ctx.createGain(); ring.gain.value = 0;
  const carrier = ctx.createOscillator(); carrier.type = "sine"; carrier.frequency.value = 55;
  carrier.connect(ring.gain); carrier.start();
  const bp = ctx.createBiquadFilter(); bp.type = "peaking"; bp.frequency.value = 1500; bp.Q.value = 1.2; bp.gain.value = 6;
  const boost = ctx.createGain(); boost.gain.value = 1.8;
  link(src, ps, ring, bp, boost, out);
  return gain;
}

let activeRecorder = null;
function makeAttachment(previewEl) {
  let visuals = [], voice = null, busy = 0, rec = null, queue = Promise.resolve();
  const slots = () => {
    let vis = previewEl.querySelector(":scope > .att-visuals"), vo = previewEl.querySelector(":scope > .att-voice");
    if (!vis || !vo) { vis = el("div", "att-visuals"); vo = el("div", "att-voice"); previewEl.replaceChildren(vis, vo); }
    return { vis, vo };
  };
  const full = () => visuals.length + busy >= MAX_VISUALS;
  const api = {
    get: () => (visuals.length || voice ? { visuals: [...visuals], voice } : null),
    busy: () => busy > 0 || !!rec || choosing,
    recording: () => !!rec || choosing,
    clear() { if (rec) stopRec(true); choosing = false; visuals = []; voice = null; draw(); },
    add(file) {
      if (!nickname) { toast("Pick a nickname first."); return; }
      if (full()) { toast(`You can add up to ${MAX_VISUALS} photos or GIFs per post.`); return; }
      busy++; draw();
      queue = queue.then(async () => {
        try { const img = await compressImage(file); if (visuals.length < MAX_VISUALS) visuals.push({ kind: "image", ...img }); }
        catch (e) { toast(e.message || "Couldn't use that file."); }
        busy--; draw();
      });
      return queue;
    },
    setGif(g) {
      if (!nickname) { toast("Pick a nickname first."); return; }
      if (full()) { toast(`You can add up to ${MAX_VISUALS} photos or GIFs per post.`); return; }
      visuals.push({ kind: "gif", url: g.url, title: g.title || "GIF" }); draw();
    },
    record() {
      if (!nickname) { toast("Pick a nickname first."); return; }
      if (rec) { stopRec(false); return; }
      if (choosing) { choosing = false; draw(); return; }
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !(window.AudioContext || window.webkitAudioContext)) {
        toast("Voice notes aren't supported in this browser."); return;
      }
      if (activeRecorder && activeRecorder !== api) activeRecorder.clear();
      choosing = true; drawChooser();
    },
  };
  let choosing = false, fxChoice = preferredFx;
  function drawChooser() {
    previewEl.hidden = false;
    const box = el("div", "fx-chooser");
    const head = el("div", "fx-head");
    head.append(el("strong", "", "Choose your voice"), el("span", "", "Applied while you record, so your real voice is never saved."));
    const chips = el("div", "fx-chips");
    const warn = el("p", "fx-warn", "Heads up: your real voice may give away who you are.");
    const paint = () => {
      chips.querySelectorAll(".fx-chip").forEach(c => { const on = c.dataset.fx === fxChoice; c.classList.toggle("on", on); c.setAttribute("aria-pressed", String(on)); });
      warn.hidden = fxChoice !== "orig";
    };
    for (const f of VOICE_FX) {
      const c = el("button", "fx-chip"); c.type = "button"; c.dataset.fx = f.id;
      c.append(el("span", "fx-ico", f.icon), el("span", "", f.name));
      c.addEventListener("click", () => { fxChoice = f.id; paint(); });
      chips.append(c);
    }
    const go = el("button", "rec-go"); go.type = "button"; go.innerHTML = '<span class="rec-dot" aria-hidden="true"></span> Start recording';
    go.addEventListener("click", () => startRecording(fxChoice));
    const cancel = el("button", "rec-cancel", "Cancel"); cancel.type = "button";
    cancel.addEventListener("click", () => { choosing = false; draw(); });
    const acts = el("div", "fx-actions"); acts.append(go, cancel);
    box.append(head, chips, warn, acts);
    previewEl.hidden = false;
    slots().vo.replaceChildren(box);
    paint();
  }
  async function startRecording(fx) {
    choosing = false;
    preferredFx = fx; try { localStorage.setItem("ss-voice-fx", fx); } catch {}
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    try { await ctx.resume(); } catch {}
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (e) {
      ctx.close?.(); draw();
      toast(e && e.name === "NotAllowedError" ? "Microphone blocked. Allow mic access from the address bar and try again." : "Couldn't start the microphone.");
      return;
    }
    let outStream = stream;
    try {
      const src = ctx.createMediaStreamSource(stream);
      const dest = ctx.createMediaStreamDestination();
      voiceChain(ctx, src, fx).connect(dest);
      outStream = dest.stream;
    } catch (e) {
      console.error(e);
      if (fx !== "orig") { stream.getTracks().forEach(t => t.stop()); ctx.close?.(); draw(); toast("Voice effects aren't supported in this browser."); return; }
    }
    const types = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4", "audio/webm"];
    const mime = types.find(t => MediaRecorder.isTypeSupported?.(t)) || "";
    let mr;
    try { mr = new MediaRecorder(outStream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 24000 }); }
    catch { mr = new MediaRecorder(outStream); }
    const r = { mr, stream, ctx, fx, chunks: [], bytes: 0, start: Date.now(), end: 0, cancelled: false, timer: null };
    rec = r; activeRecorder = api;
    mr.ondataavailable = (e) => { if (e.data && e.data.size) { r.chunks.push(e.data); r.bytes += e.data.size; if (r.bytes > VOICE_MAX_BYTES && rec === r) stopRec(false); } };
    mr.onstop = () => finish(r);
    mr.start(1000);
    r.timer = setInterval(() => { if ((Date.now() - r.start) / 1000 >= VOICE_MAX_SEC) stopRec(false); else drawRec(); }, 250);
    drawRec();
  };
  function stopRec(cancel) {
    const r = rec; if (!r) return;
    r.cancelled = cancel; r.end = Date.now();
    clearInterval(r.timer);
    if (r.mr.state !== "inactive") r.mr.stop(); else finish(r);
    setTimeout(() => { r.stream.getTracks().forEach(t => t.stop()); r.ctx?.close?.().catch?.(() => {}); }, 300);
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
      voice = { data, dur: Math.min(dur, VOICE_MAX_SEC), vfx: r.fx };
    } catch (e) { toast(e.message || "Couldn't save that recording."); }
    draw();
  }
  function drawRec() {
    if (!rec) return;
    previewEl.hidden = false;
    const { vo } = slots();
    let bar = vo.querySelector(".rec-bar");
    if (!bar) {
      bar = el("div", "rec-bar");
      const stop = el("button", "rec-stop", "Stop"); stop.type = "button";
      stop.addEventListener("click", () => stopRec(false));
      const cancel = el("button", "rec-cancel", "Cancel"); cancel.type = "button";
      cancel.addEventListener("click", () => stopRec(true));
      const f = fxById(rec.fx) || VOICE_FX[0];
      bar.append(el("span", "rec-dot"), el("span", "rec-label", `Recording as ${f.icon} ${f.name}`), el("b", "rec-time", "0:00"), el("span", "rec-max", "/ 1:00"), stop, cancel);
      vo.replaceChildren(bar);
    }
    bar.querySelector(".rec-time").textContent = fmtDur((Date.now() - rec.start) / 1000, true);
  }
  function removeBtn(label, onClick) {
    const x = el("button", "attach-remove", "×"); x.type = "button"; x.setAttribute("aria-label", label); x.title = label;
    x.addEventListener("click", onClick);
    return x;
  }
  function draw() {
    const active = visuals.length || voice || busy || rec || choosing;
    if (!active) { previewEl.hidden = true; previewEl.replaceChildren(); return; }
    previewEl.hidden = false;
    const { vis, vo } = slots();
    const tiles = visuals.map((v, i) => {
      const t = el("div", "att-tile" + (v.kind === "gif" ? " is-gif" : ""));
      const img = el("img"); img.src = v.kind === "gif" ? v.url : v.data; img.alt = v.kind === "gif" ? "GIF ready to post" : "Photo ready to post";
      t.append(img, removeBtn(v.kind === "gif" ? "Remove GIF" : "Remove photo", () => { visuals.splice(i, 1); draw(); }));
      if (v.kind === "gif") t.append(el("span", "gif-tag", "GIF"));
      return t;
    });
    for (let i = 0; i < busy; i++) tiles.push(el("div", "att-tile att-loading", "Preparing…"));
    vis.replaceChildren(...tiles);
    vis.hidden = !tiles.length;
    if (rec || choosing) return;
    if (voice) {
      const data = voice.data, key = "local:" + Math.random().toString(36).slice(2);
      const wrap = el("div", "voice-preview");
      wrap.append(voiceBox(key, async () => data, voice.dur, voice.vfx), removeBtn("Remove voice note", () => { voice = null; draw(); }));
      vo.replaceChildren(wrap);
    } else vo.replaceChildren();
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
  b.addEventListener("click", () => pickPhoto(f => attach.add(f), "image/*", true));
  return b;
}
/* drop or paste an image into a box */
function acceptImages(zone, attach) {
  zone.addEventListener("dragover", e => { if ([...(e.dataTransfer?.types || [])].includes("Files")) { e.preventDefault(); zone.classList.add("dragging"); } });
  zone.addEventListener("dragleave", e => { if (!zone.contains(e.relatedTarget)) zone.classList.remove("dragging"); });
  zone.addEventListener("drop", e => {
    zone.classList.remove("dragging");
    const fs = [...(e.dataTransfer?.files || [])].filter(f => f.type.startsWith("image/"));
    if (fs.length) { e.preventDefault(); fs.forEach(f => attach.add(f)); }
  });
  zone.addEventListener("paste", e => {
    const fs = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith("image/"));
    if (fs.length) { e.preventDefault(); fs.forEach(f => attach.add(f)); }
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
function voiceBox(key, getData, dur, vfx) {
  const box = el("div", "voice"); box.dataset.v = key; box._dur = Number(dur) || 0;
  const btn = el("button", "voice-play"); btn.type = "button"; btn.setAttribute("aria-label", "Play voice note");
  const track = el("div", "voice-track"); track.append(el("div", "voice-fill"));
  for (let i = 0; i < 28; i++) { const bar = el("i"); bar.style.height = (30 + Math.abs(Math.sin(i * 1.7 + key.length)) * 70) + "%"; track.append(bar); }
  const f = fxById(vfx);
  const ico = el("span", "voice-ico", f ? f.icon : "🎤"); if (f) ico.title = `${f.name} voice`;
  box.append(btn, track, el("span", "voice-time", fmtDur(box._dur)), ico);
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
const imageIdsOf = (item) => [item?.img, ...Object.values(item?.imgs || {})].filter(v => typeof v === "string");
const gifUrlsOf = (item) => [item?.gif, ...Object.values(item?.gifs || {})].filter(v => typeof v === "string" && GIF_RE.test(v));
function mediaNodes(item, size) {
  const out = [];
  const nodes = [...imageIdsOf(item).map(id => mediaBox(id, size)), ...gifUrlsOf(item).map(u => gifBox(u, size))].slice(0, MAX_VISUALS);
  if (nodes.length === 1) out.push(nodes[0]);
  else if (nodes.length > 1) { const g = el("div", `media-grid n${nodes.length} ${size || ""}`); g.append(...nodes); out.push(g); }
  if (typeof item.voice === "string") out.push(voiceBox("db:" + item.voice, () => loadAudio(item.voice), item.dur, item.vfx));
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
  if (m) {
    const imgs = {}, gifs = {};
    let ni = 0, ng = 0;
    for (const v of m.visuals.slice(0, MAX_VISUALS)) {
      if (v.kind === "image") {
        const imgId = newKey("images");
        const node = { data: v.data, uid, createdAt: now, post: postId || id };
        if (v.w && v.h) { node.w = v.w; node.h = v.h; }
        changes[`images/${imgId}`] = node;
        imgs[ni++] = imgId;
      } else if (v.kind === "gif") gifs[ng++] = v.url;
    }
    if (ni) post.imgs = imgs;
    if (ng) post.gifs = gifs;
    if (m.voice) {
      const vId = newKey("audio");
      changes[`audio/${vId}`] = { data: m.voice.data, dur: m.voice.dur, uid, createdAt: now, post: postId || id };
      post.voice = vId; post.dur = m.voice.dur;
      if (fxById(m.voice.vfx)) { changes[`audio/${vId}`].vfx = m.voice.vfx; post.vfx = m.voice.vfx; }
    }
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
    const names = Object.keys(data[key] || {}).map(nameOf);
    b.title = (on ? "Tap to remove your reaction. " : "") + `${emo} ${names.slice(0, 8).join(", ")}${names.length > 8 ? ` +${names.length - 8}` : ""}`;
    b.addEventListener("click", () => toggleReaction(postId, key));
    wrap.append(b);
  }
  const add = el("button", "add-react"); add.type = "button"; add.setAttribute("aria-label", "Add a reaction"); add.title = "React";
  add.innerHTML = '<span aria-hidden="true">😊</span><span aria-hidden="true">+</span>';
  add.addEventListener("click", () => openPop(add, REACTIONS.map(([k, e, t]) => [k, e, t]), key => toggleReaction(postId, key), 6));
  wrap.append(add);
  const people = reactorsOf(postId);
  if (people.length) {
    const who = el("button", "who-btn"); who.type = "button";
    const first = people.slice(0, 2).map(id => id === uid ? "You" : nameOf(id));
    who.append(el("span", "who-eyes", "👀"), el("span", "who-text", first.join(", ") + (people.length > 2 ? ` +${people.length - 2}` : "")));
    who.title = "See who reacted"; who.setAttribute("aria-label", `See who reacted (${people.length})`);
    who.addEventListener("click", () => openWho(who, postId));
    wrap.append(who);
  }
  return wrap;
}
const nameOf = (id) => safeText(presenceData[id]?.nick || "A Santa", 60);
function reactorsOf(postId) {
  const set = new Set();
  for (const users of Object.values(state.reactions?.[postId] || {})) for (const u of Object.keys(users || {})) set.add(u);
  return [...set];
}
function openWho(anchor, postId) {
  const data = state.reactions?.[postId] || {};
  const nodes = [el("div", "who-title", `Reactions · ${plural(reactorsOf(postId).length, "person", "people")}`)];
  for (const [key, emo, title] of REACTIONS) {
    const ids = Object.keys(data[key] || {});
    if (!ids.length) continue;
    const row = el("div", "who-row");
    row.append(el("span", "who-emoji", emo));
    const list = el("div", "who-people");
    ids.sort((a, b) => (a === uid ? -1 : b === uid ? 1 : nameOf(a).localeCompare(nameOf(b))));
    for (const id of ids) {
      const chip = el("span", "who-person");
      chip.append(avatarEl(id, nameOf(id), "who-av"), el("span", "", id === uid ? `${nameOf(id)} (you)` : nameOf(id)));
      list.append(chip);
    }
    row.append(list);
    nodes.push(row);
  }
  openListPop(anchor, nodes, "Who reacted");
}

/* ---------- replies ---------- */
async function sendReply(postId, text, attach) {
  if (!db || !uid) { toast("Connect Firebase first. See the README setup guide."); return false; }
  if (!nickname) { toast("Pick a nickname first."); $("nickInput").focus(); return false; }
  if (attach.busy()) { toast(attach.recording() ? "Finish or cancel the voice note first." : "Hold on, the photo is still being prepared."); return false; }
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
  const name = safeText(r.alias || "Anonymous", 60);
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
    for (const i of imageIdsOf(r)) ch[`images/${i}`] = null;
    if (typeof r.voice === "string") ch[`audio/${r.voice}`] = null;
    return update(ref(db), ch);
  }));
  row.append(avatarEl(r.uid, name, "reply-avatar"), box);
  return row;
}

/* ---------- dare proofs ---------- */
async function sendProof(dareId, text, attach) {
  if (!db || !uid) { toast("Connect Firebase first. See the README setup guide."); return false; }
  if (!nickname) { toast("Pick a nickname first."); $("nickInput").focus(); return false; }
  if (attach.busy()) { toast(attach.recording() ? "Finish or cancel the voice note first." : "Hold on, the photo is still being prepared."); return false; }
  if (!text && !attach.get()) { toast("Add a photo, GIF, voice note or a few words as proof."); return false; }
  try {
    await savePost(`proofs/${dareId}`, text ? { text: text.slice(0, 300) } : {}, attach, dareId);
    attach.clear(); toast("Proof posted! ✅ Legend.");
    return true;
  } catch (error) { console.error(error); toast("Could not post proof. Check database rules."); return false; }
}
function proofRow(dareId, pid, r) {
  const row = replyRow(dareId, pid, r);
  row.classList.add("proof");
  const del = row.querySelector(".delete-btn");
  if (del) {
    const fresh = deleteButton(`proof:${dareId}:${pid}`, () => {
      const ch = { [`proofs/${dareId}/${pid}`]: null };
      for (const i of imageIdsOf(r)) ch[`images/${i}`] = null;
      if (typeof r.voice === "string") ch[`audio/${r.voice}`] = null;
      return update(ref(db), ch);
    });
    del.replaceWith(fresh);
  }
  const head = row.querySelector(".reply-head strong");
  if (head) head.prepend(el("span", "proof-tick", "✅"));
  return row;
}
function miniComposer(placeholderHint, maxLen, onSend) {
  const preview = el("div", "attach-preview small"); preview.hidden = true;
  const attach = makeAttachment(preview);
  const form = el("form", "reply-form");
  const input = el("input"); input.maxLength = maxLen; input.autocomplete = "off"; input.setAttribute("aria-label", placeholderHint);
  const send = el("button", "send-btn small"); send.type = "submit"; send.setAttribute("aria-label", "Send"); send.innerHTML = SEND_SVG;
  const tools = el("div", "reply-tools");
  tools.append(emojiButton(input), photoButton(attach), gifButton(attach), micButton(attach));
  form.append(tools, input, send);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text && !attach.get()) return;
    send.disabled = true;
    if (await onSend(text, attach)) input.value = "";
    send.disabled = !nickname; input.focus();
  });
  lockWithin(form, !nickname);
  return { preview, form, input, attach };
}

/* ---------- posts (kept in place so reply boxes keep their text) ---------- */
function buildCard(id, kind) {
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
  if (kind === "dares") {
    const proofBox = el("div", "thread proof-thread"); proofBox.hidden = true;
    const plist = el("div", "replies");
    const pc = miniComposer("Add your proof", 300, (text, a) => sendProof(id, text, a));
    acceptImages(proofBox, pc.attach);
    const phead = el("div", "proof-head", "✅ Proofs: show you did this dare with a photo, GIF, voice note or a few words.");
    proofBox.append(phead, plist, pc.preview, pc.form);
    card.append(proofBox);
    Object.assign(card._parts, { proofBox, plist, pinput: pc.input });
  }
  lockWithin(form, !nickname);
  return card;
}
function updateCard(kind, card, id, item) {
  const p = card._parts, mine = !!(uid && item.uid === uid);
  card.classList.toggle("mine", mine);
  p.who.replaceChildren(avatarEl(item.uid, item.alias || "Anonymous", "card-av"), el("span", "who-name", safeText(item.alias || "Anonymous", 60)));
  if (mine) p.who.append(el("em", "you-tag", "You"));
  p.time.textContent = formatTime(item.createdAt);
  p.body.textContent = safeText(item.text);
  p.body.hidden = !item.text;
  const sig = JSON.stringify([imageIdsOf(item), gifUrlsOf(item), item.voice || ""]);
  card.classList.toggle("has-photo", !!(imageIdsOf(item).length || gifUrlsOf(item).length));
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
  let proofs = [];
  if (kind === "dares") {
    proofs = Object.entries(state.proofs?.[id] || {}).sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
    const pOpen = openProofs.has(id);
    const iDid = proofs.some(([, r]) => r.uid === uid);
    const pb = el("button", "proof-btn" + (pOpen ? " open" : "") + (iDid ? " done" : ""),
      proofs.length ? `✅ ${proofs.length} done${iDid ? " · incl. you" : ""}` : "✅ Done it!");
    pb.type = "button"; pb.setAttribute("aria-expanded", String(pOpen));
    pb.title = "Show or add proof that you completed this dare";
    pb.addEventListener("click", () => {
      if (openProofs.has(id)) openProofs.delete(id); else openProofs.add(id);
      renderAll();
      if (openProofs.has(id) && nickname) p.pinput.focus();
    });
    acts.push(pb);
  }
  if (mine) acts.push(deleteButton(`${kind}:${id}`, () => {
    const ch = { [`${kind}/${id}`]: null, [`replies/${id}`]: null, [`reactions/${id}`]: null };
    if (kind === "dares") ch[`proofs/${id}`] = null;
    for (const i of imageIdsOf(item)) ch[`images/${i}`] = null;
    if (typeof item.voice === "string") ch[`audio/${item.voice}`] = null;
    for (const [, r] of [...replies, ...proofs]) {
      for (const i of imageIdsOf(r)) ch[`images/${i}`] = null;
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
  if (kind === "dares") {
    const pOpen = openProofs.has(id);
    p.proofBox.hidden = !pOpen;
    if (pOpen) p.plist.replaceChildren(...(proofs.length ? proofs.map(([pid, r]) => proofRow(id, pid, r)) : [el("div", "reply-empty", "Nobody has done this one yet. Be the first! 🏆")]));
    p.pinput.placeholder = nickname ? "Describe your proof (optional with a photo/voice)…" : "Pick a nickname to add proof…";
  }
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
  for (const [id, c] of map) if (!keep.has(id)) { c.remove(); map.delete(id); openThreads.delete(id); openProofs.delete(id); }
  entries.forEach(([id, item], i) => {
    let c = map.get(id);
    if (!c) { c = buildCard(id, kind); map.set(id, c); }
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
    const name = el("div", "chat-name");
    name.append(avatarEl(item.uid, item.alias || "Anonymous", "chat-av"), el("span", "", safeText(item.alias || "Anonymous", 60) + (mine ? " · You" : "")));
    const body = el("p", "", safeText(item.text));
    const foot = el("div", "chat-time");
    if (mine) foot.append(deleteButton(`chat:${id}`, () => remove(ref(db, `chat/${id}`))));
    foot.append(el("span", "", formatTime(item.createdAt)));
    bubble.append(name, body, foot);
    return bubble;
  }));
  if (nearBottom || entries.length < 8) feed.scrollTop = feed.scrollHeight;
}

function renderProofWall() {
  const feed = $("proofFeed");
  const all = [];
  for (const [dareId, group] of Object.entries(state.proofs || {})) {
    const dare = state.dares?.[dareId];
    if (!dare || !group) continue;
    for (const [pid, r] of Object.entries(group)) if (r && typeof r === "object") all.push({ dareId, pid, r, dare });
  }
  all.sort((a, b) => (b.r.createdAt || 0) - (a.r.createdAt || 0));
  $("proofTotal").textContent = plural(all.length, "proof", "proofs");
  const doers = new Set(all.map(x => x.r.uid));
  $("proofDoers").textContent = doers.size ? `${plural(doers.size, "person has", "people have")} completed dares` : "";
  if (!all.length) { feed.innerHTML = '<div class="empty-state">No proofs yet. Open a dare and tap ✅ Done it! to post the first one.</div>'; return; }
  feed.replaceChildren(...all.slice(0, 80).map(({ dareId, pid, r, dare }) => {
    const card = el("article", "feed-card proof-card");
    const ctx = el("button", "proof-ctx"); ctx.type = "button";
    ctx.append(el("span", "proof-ctx-label", "🎯 Dare"), el("span", "proof-ctx-text", safeText(dare.text || (dare.voice ? "🎤 Voice dare" : (imageIdsOf(dare).length || gifUrlsOf(dare).length) ? "📷 Photo dare" : "Dare"), 140)));
    ctx.title = "Open this dare";
    ctx.addEventListener("click", () => jumpToDare(dareId, true));
    card.append(ctx, proofRow(dareId, pid, r));
    return card;
  }));
}
function jumpToDare(dareId, withProofs) {
  if (withProofs) openProofs.add(dareId);
  document.querySelector('.tab[data-panel="wallPanel"]').click();
  renderAll();
  const c = cards.dares.get(dareId);
  if (c) { c.scrollIntoView({ behavior: "smooth", block: "center" }); c.classList.add("flash"); setTimeout(() => c.classList.remove("flash"), 1600); }
}

/* ---------- Dare of the Day + leaderboards ---------- */
const reactCount = (id) => Object.values(state.reactions?.[id] || {}).reduce((n, u) => n + Object.keys(u || {}).length, 0);
const dareLabel = (d) => safeText(d.text || (d.voice ? "🎤 Voice dare" : (imageIdsOf(d).length || gifUrlsOf(d).length) ? "📷 Photo dare" : "Dare"), 160);
function scoredDares() {
  return Object.entries(state.dares || {}).filter(([, d]) => d && typeof d === "object").map(([id, d]) => ({
    id, d, score: reactCount(id),
    proofs: Object.keys(state.proofs?.[id] || {}).length,
    replies: Object.keys(state.replies?.[id] || {}).length,
  }));
}
const rankDares = (a, b) => b.score - a.score || b.proofs - a.proofs || b.replies - a.replies || (a.d.createdAt || 0) - (b.d.createdAt || 0);
function topEmojis(id) {
  const data = state.reactions?.[id] || {};
  return REACTIONS.map(([k, e]) => [e, Object.keys(data[k] || {}).length]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]).slice(0, 4);
}
function dotdCard(target) {
  const all = scoredDares();
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const today = all.filter(x => (x.d.createdAt || 0) >= midnight.getTime() && x.score > 0).sort(rankDares);
  let win = today[0], champ = false;
  if (!win) { win = all.filter(x => x.score > 0).sort(rankDares)[0]; champ = !!win; }
  const box = el("div", "dotd" + (champ ? " champ" : ""));
  const head = el("div", "dotd-head");
  head.append(el("span", "dotd-crown", champ ? "👑" : "🏆"), el("div", "dotd-titles"));
  head.lastChild.append(el("strong", "", champ ? "Reigning champion" : "Dare of the Day"),
    el("span", "", champ ? "No dare posted today has reactions yet. React to crown today's winner!" : "Most reactions on a dare posted today"));
  box.append(head);
  if (!win) {
    box.append(el("p", "dotd-empty", "The crown is up for grabs. React to your favourite dare to pick today's winner! 🎯"));
    target.replaceChildren(box); return;
  }
  const quote = el("p", "dotd-text", dareLabel(win.d));
  const by = el("div", "dotd-by");
  by.append(avatarEl(win.d.uid, win.d.alias || "Anonymous", "dotd-av"), el("span", "", safeText(win.d.alias || "Anonymous", 60) + (win.d.uid === uid ? " (you!)" : "")));
  const stats = el("div", "dotd-stats");
  const big = el("div", "dotd-score"); big.append(el("b", "", String(win.score)), el("span", "", win.score === 1 ? "reaction" : "reactions"));
  const em = el("div", "dotd-emojis"); for (const [e, n] of topEmojis(win.id)) em.append(el("span", "", `${e} ${n}`));
  stats.append(big, em);
  const meta = el("div", "dotd-meta", [win.proofs ? `✅ ${plural(win.proofs, "proof", "proofs")}` : "", win.replies ? `💬 ${plural(win.replies, "reply", "replies")}` : ""].filter(Boolean).join(" · ") || "Be the first to do it ✅");
  const go = el("button", "btn btn-green btn-sm dotd-go", "Open dare ↗"); go.type = "button";
  go.addEventListener("click", () => jumpToDare(win.id, false));
  box.append(quote, by, stats, meta, go);
  if (!champ && today.length > 1) {
    const ru = today[1];
    const r = el("button", "dotd-runner"); r.type = "button";
    r.append(el("span", "", "🥈 Runner-up"), el("span", "dotd-runner-text", dareLabel(ru.d)), el("b", "", String(ru.score)));
    r.addEventListener("click", () => jumpToDare(ru.id, false));
    box.append(r);
  }
  target.replaceChildren(box);
}
function renderSidebars() {
  dotdCard($("dotdSide"));
  dotdCard($("dotdInline"));
  // trending: today, else last 7 days
  const all = scoredDares().filter(x => x.score > 0);
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  let list = all.filter(x => (x.d.createdAt || 0) >= midnight.getTime()).sort(rankDares), span = "today";
  if (list.length < 3) { list = all.filter(x => (x.d.createdAt || 0) >= Date.now() - 7 * 864e5).sort(rankDares); span = "this week"; }
  $("trendSpan").textContent = span;
  const tl = $("trendList");
  if (!list.length) tl.replaceChildren(el("p", "side-empty", "No reactions yet. Be the first to react! 😂"));
  else tl.replaceChildren(...list.slice(0, 5).map((x, i) => {
    const b = el("button", "trend-item"); b.type = "button";
    b.append(el("span", "trend-rank", ["🥇", "🥈", "🥉", "4", "5"][i]), el("span", "trend-text", dareLabel(x.d)), el("span", "trend-score", `🔥 ${x.score}`));
    b.addEventListener("click", () => jumpToDare(x.id, false));
    return b;
  }));
  // top Santas: reactions received on all their posts
  const totals = new Map();
  for (const kind of ["dares", "photos", "updates"]) for (const [id, p] of Object.entries(state[kind] || {})) {
    if (!p || typeof p.uid !== "string") continue;
    const n = reactCount(id); if (!n) continue;
    const t = totals.get(p.uid) || { n: 0, name: p.alias };
    t.n += n; totals.set(p.uid, t);
  }
  const top = [...totals.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 5);
  const sl = $("santaList");
  if (!top.length) sl.replaceChildren(el("p", "side-empty", "Post a dare or photo to get on the board 🎅"));
  else sl.replaceChildren(...top.map(([id, t], i) => {
    const row = el("div", "santa-item" + (id === uid ? " me" : ""));
    const name = presenceData[id]?.nick || t.name || "A Santa";
    row.append(el("span", "trend-rank", ["🥇", "🥈", "🥉", "4", "5"][i]), avatarEl(id, name, "santa-av"), el("span", "santa-name", safeText(name, 60) + (id === uid ? " (you)" : "")), el("span", "trend-score", `❤️ ${t.n}`));
    return row;
  }));
}
function renderAll() { renderFeed("dares"); renderFeed("photos"); renderFeed("updates"); renderChat(); renderProofWall(); renderSidebars(); }
setInterval(() => { if (db) renderSidebars(); }, 5 * 60 * 1000); // roll over at midnight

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
$("nickEmoji").addEventListener("click", () => openPop($("nickEmoji"), emojiItems, emo => insertEmoji($("nickInput"), emo)));
const showNickForm = (editing=false) => {
  $("nickForm").hidden = false; $("nickDisplay").hidden = true; $("nickCancel").hidden = !editing;
  $("nickTitle").textContent = editing ? "Change your nickname" : "Pick your nickname";
  setNickHint(NICK_HINT);
  if (editing) { $("nickInput").value = nickname; $("nickInput").focus(); $("nickInput").select(); }
};
const showNickDisplay = () => {
  $("nickForm").hidden = true; $("nickDisplay").hidden = false;
  $("nickName").textContent = nickname; paintAvatar($("nickAvatar"), uid, nickname);
};

$("nickForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = cleanNick($("nickInput").value);
  const problem = nickProblem(name);
  if (problem) { setNickHint(problem, true); return; }
  if (!db || !uid) { toast("Connect Firebase first. See the README setup guide."); return; }
  if (name === nickname) { showNickDisplay(); return; }
  const newK = name.toLowerCase(), oldK = nickname ? nickname.toLowerCase() : null;
  const changes = { [`users/${uid}/nickname`]: name, [`presence/${uid}/nick`]: name };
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
$("nickInput").addEventListener("input", () => setNickHint(NICK_HINT));

/* ---------- Team pulse: who joined, who is online (nicknames only) ---------- */
let presenceData = {}, nickCount = 0, connKey = null, connected = false, peopleOpen = false;
const fmtAgo = (t) => {
  if (!t) return "a while ago";
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
};
const statusOf = (p) => {
  const live = p && p.conns && typeof p.conns === "object" && Object.keys(p.conns).length > 0;
  return !live ? "offline" : p.away ? "away" : "online";
};
async function goOnline() {
  if (!db || !uid || !nickname || !connected) return;
  const base = `presence/${uid}`;
  if (!connKey) connKey = push(ref(db, `${base}/conns`)).key;
  try {
    await onDisconnect(ref(db, `${base}/conns/${connKey}`)).remove();
    await onDisconnect(ref(db, `${base}/lastSeen`)).set(serverTimestamp());
    await update(ref(db), {
      [`${base}/nick`]: nickname,
      [`${base}/conns/${connKey}`]: true,
      [`${base}/lastSeen`]: serverTimestamp(),
      [`${base}/away`]: document.hidden,
    });
  } catch (e) { console.error(e); }
}
function setAway() {
  if (!db || !uid || !nickname || !connected) return;
  update(ref(db), { [`presence/${uid}/away`]: document.hidden, [`presence/${uid}/lastSeen`]: serverTimestamp() }).catch(console.error);
}
function startPresence() {
  onValue(ref(db, ".info/connected"), snap => { connected = snap.val() === true; if (connected) goOnline(); });
  let avSig = "";
  onValue(ref(db, "presence"), snap => {
    presenceData = snap.val() || {};
    const sig = Object.entries(presenceData).map(([k, p]) => k + "=" + (p && p.av || "")).sort().join(",");
    renderPulse();
    if (sig !== avSig) { avSig = sig; renderAll(); if (nickname) paintAvatar($("nickAvatar"), uid, nickname); }
  });
  onValue(ref(db, "nicknames"), snap => { const v = snap.val(); nickCount = v ? Object.keys(v).length : 0; renderPulse(); });
  document.addEventListener("visibilitychange", setAway);
  setInterval(renderPulse, 60000);
}
function personRow(id, p, small) {
  const st = statusOf(p), name = safeText(p.nick || "Anonymous", 60);
  const canDm = id !== uid;
  const row = el(small && canDm ? "button" : "div", "person " + st + (small ? " mini" : "") + (canDm ? " can-dm" : ""));
  const av = avatarEl(id, name, "person-av"); av.append(el("i", "person-dot"));
  if (small) {
    if (canDm) { row.type = "button"; row.title = `Message ${name} privately`; row.addEventListener("click", () => openThread(id)); }
    else row.title = `${name} (you)`;
    row.append(av, el("span", "person-name", name));
    return row;
  }
  const info = el("div", "person-info");
  const n = el("strong", "", name); if (id === uid) n.append(el("em", "you-tag", "You"));
  info.append(n, el("span", "", st === "online" ? "Online now" : st === "away" ? "Away · tab in background" : `Last seen ${fmtAgo(p.lastSeen)}`));
  row.append(av, info);
  if (canDm) {
    const b = el("button", "person-msg", "💬"); b.type = "button"; b.title = `Message ${name} privately`; b.setAttribute("aria-label", `Message ${name} privately`);
    b.addEventListener("click", () => openThread(id));
    row.append(b);
  }
  return row;
}
function renderPulse() {
  const entries = Object.entries(presenceData).filter(([, p]) => p && typeof p.nick === "string");
  const order = { online: 0, away: 1, offline: 2 };
  entries.sort((a, b) => order[statusOf(a[1])] - order[statusOf(b[1])] || (b[1].lastSeen || 0) - (a[1].lastSeen || 0));
  const online = entries.filter(([, p]) => statusOf(p) === "online");
  const away = entries.filter(([, p]) => statusOf(p) === "away");
  const joined = Math.max(nickCount, entries.length);
  $("statJoined").textContent = joined;
  $("statTeam").textContent = TEAM_SIZE;
  $("joinedBar").style.width = Math.min(100, joined / TEAM_SIZE * 100) + "%";
  $("joinedNote").textContent = joined >= TEAM_SIZE ? "Everyone's in! 🎉" : `${TEAM_SIZE - joined} still to join`;
  $("statOnline").textContent = online.length;
  $("statAway").textContent = away.length;
  $("liveCount").textContent = online.length ? `${online.length} online` : "Live community";
  const here = [...online, ...away], shown = here.slice(0, 14);
  const av = $("onlineAvatars");
  if (!here.length) av.replaceChildren(el("span", "pulse-empty", "Nobody else is here right now."));
  else {
    av.replaceChildren(...shown.map(([id, p]) => personRow(id, p, true)));
    if (here.length > shown.length) av.append(el("span", "more-count", `+${here.length - shown.length}`));
  }
  $("peopleToggle").textContent = peopleOpen ? "Hide list" : `See everyone (${entries.length})`;
  $("peopleToggle").setAttribute("aria-expanded", String(peopleOpen));
  const list = $("peopleList");
  list.hidden = !peopleOpen;
  if (peopleOpen) list.replaceChildren(...(entries.length ? entries.map(([id, p]) => personRow(id, p, false)) : [el("div", "pulse-empty", "No one has visited yet.")]));
  refreshDmChrome();
}
$("peopleToggle").addEventListener("click", () => { peopleOpen = !peopleOpen; renderPulse(); });

/* ---------- profile pictures: fun avatars or an uploaded picture ---------- */
const AV_EMOJIS = "🦊 🐻 🐼 🐨 🐯 🦁 🐸 🐵 🦄 🐧 🐙 🦉 🐶 🐱 🐭 🐰 🦖 👻 🤖 👽 🎅 🤶 ⛄ 🦌 🎄 🍪 🧁 🍕 🌶️ ☕ 🎧 🚀".split(" ");
const AV_COLORS = [["#2bb673","#6fa0f2"],["#ff7b7b","#f2c46d"],["#a98bff","#6fa0f2"],["#ffb347","#ff6f61"],["#4ad6d0","#8f7bd8"],["#f08bd9","#f5576c"],["#43e97b","#2bb673"],["#5b8def","#183463"]];
const avGrad = (i) => { const c = AV_COLORS[Math.abs(Number(i) || 0) % AV_COLORS.length]; return `linear-gradient(135deg, ${c[0]}, ${c[1]})`; };
function parseAv(av) {
  if (typeof av !== "string") return null;
  if (av.startsWith("e:")) { const parts = av.slice(2).split(":"); const color = Number(parts.pop()); return { kind: "emoji", emoji: parts.join(":"), color }; }
  if (av.startsWith("p:")) return { kind: "photo", ver: av.slice(2) };
  return null;
}
const avPhotoMem = new Map();
function avatarPhoto(id, ver) {
  const key = id + "|" + ver;
  if (avPhotoMem.has(key)) return avPhotoMem.get(key);
  const pr = (async () => {
    try { const c = localStorage.getItem("ss-av-" + id); if (c && c.startsWith(ver + "|")) return c.slice(ver.length + 1); } catch {}
    try {
      const snap = await get(ref(db, `avatars/${id}`)); const v = snap.val();
      if (!v || typeof v.data !== "string") return null;
      try { localStorage.setItem("ss-av-" + id, String(v.v) + "|" + v.data); } catch {}
      return v.data;
    } catch (e) { console.error(e); return null; }
  })();
  avPhotoMem.set(key, pr);
  return pr;
}
/* paint an avatar into an element that may also hold a status dot */
function paintAvatar(box, id, name, override) {
  let face = box.querySelector(":scope > .av-face");
  if (!face) { face = el("span", "av-face"); box.prepend(face); }
  const a = override !== undefined ? parseAv(override) : parseAv(presenceData[id]?.av);
  box.classList.remove("emoji-av", "photo-av");
  face.style.backgroundImage = ""; box.style.background = "";
  if (a && a.kind === "emoji" && a.emoji) { face.textContent = a.emoji; box.style.background = avGrad(a.color); box.classList.add("emoji-av"); return; }
  face.textContent = firstChar(name);
  if (a && a.kind === "photo" && id) {
    const want = a.ver;
    box.dataset.avVer = want;
    avatarPhoto(id, want).then(data => {
      if (!data || box.dataset.avVer !== want || !/^data:image\/jpeg;base64,/.test(data)) return;
      face.textContent = ""; face.style.backgroundImage = `url("${data}")`; box.classList.add("photo-av");
    });
  } else delete box.dataset.avVer;
}
function avatarEl(id, name, cls = "") {
  const box = el("span", "av " + cls);
  paintAvatar(box, id, name);
  return box;
}

/* profile editor */
let profDraft = null;
function openProfile() {
  if (!nickname) { toast("Pick a nickname first."); $("nickInput").focus(); return; }
  const cur = parseAv(presenceData[uid]?.av);
  profDraft = cur && cur.kind === "emoji" ? { kind: "emoji", emoji: cur.emoji, color: cur.color }
    : cur && cur.kind === "photo" ? { kind: "photo-current" } : { kind: "none", color: 0 };
  $("avGrid").replaceChildren(...AV_EMOJIS.map(e => {
    const b = el("button", "av-pick", e); b.type = "button"; b.dataset.emoji = e; b.setAttribute("aria-label", `Use ${e} avatar`);
    b.addEventListener("click", () => { profDraft = { kind: "emoji", emoji: e, color: profDraft.color ?? 0 }; drawProfile(); });
    return b;
  }));
  $("avColors").replaceChildren(...AV_COLORS.map((c, i) => {
    const b = el("button", "av-color"); b.type = "button"; b.style.background = avGrad(i); b.dataset.i = i; b.setAttribute("aria-label", `Colour ${i + 1}`);
    b.addEventListener("click", () => { if (profDraft.kind !== "emoji") profDraft = { kind: "emoji", emoji: profDraft.emoji || AV_EMOJIS[0], color: i }; else profDraft.color = i; drawProfile(); });
    return b;
  }));
  $("profileName").textContent = nickname;
  $("profileModal").hidden = false; document.body.classList.add("lb-open");
  drawProfile();
}
function closeProfile() { if ($("profileModal").hidden) return; $("profileModal").hidden = true; document.body.classList.remove("lb-open"); profDraft = null; }
function drawProfile() {
  const prev = $("profilePreview");
  if (profDraft.kind === "emoji") paintAvatar(prev, uid, nickname, `e:${profDraft.emoji}:${profDraft.color}`);
  else if (profDraft.kind === "photo-new") {
    paintAvatar(prev, uid, nickname, null);
    const face = prev.querySelector(".av-face"); face.textContent = ""; face.style.backgroundImage = `url("${profDraft.data}")`; prev.classList.add("photo-av");
  } else if (profDraft.kind === "photo-current") paintAvatar(prev, uid, nickname);
  else paintAvatar(prev, uid, nickname, null);
  $("avGrid").querySelectorAll(".av-pick").forEach(b => b.classList.toggle("on", profDraft.kind === "emoji" && b.dataset.emoji === profDraft.emoji));
  $("avColors").querySelectorAll(".av-color").forEach(b => b.classList.toggle("on", profDraft.kind === "emoji" && Number(b.dataset.i) === profDraft.color));
  $("avPhotoWarn").hidden = !(profDraft.kind === "photo-new" || profDraft.kind === "photo-current");
}
async function squareAvatar(file) {
  if (!file || !/^image\//.test(file.type)) throw new Error("Please choose an image file.");
  if (file.size > 30e6) throw new Error("That picture is too large.");
  const src = await readImage(file);
  const side = Math.min(src.width, src.height), sx = (src.width - side) / 2, sy = (src.height - side) / 2;
  for (const [px, q] of [[160, .8], [128, .75], [112, .68], [96, .62]]) {
    const c = document.createElement("canvas"); c.width = c.height = px;
    const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, px, px);
    ctx.drawImage(src, sx, sy, side, side, 0, 0, px, px);
    const data = c.toDataURL("image/jpeg", q);
    if (data.length <= 30000) return data;
  }
  throw new Error("Couldn't shrink that picture enough.");
}
$("avUpload").addEventListener("click", () => pickPhoto(async (f) => {
  try { const data = await squareAvatar(f); profDraft = { kind: "photo-new", data }; drawProfile(); }
  catch (e) { toast(e.message || "Couldn't use that picture."); }
}));
$("avReset").addEventListener("click", () => { profDraft = { kind: "none", color: 0 }; drawProfile(); });
$("profileClose").addEventListener("click", closeProfile);
$("profileModal").addEventListener("click", e => { if (e.target === $("profileModal")) closeProfile(); });
$("profileSave").addEventListener("click", async () => {
  if (!db || !uid || !nickname || !profDraft) return;
  const ch = { [`presence/${uid}/nick`]: nickname };
  if (profDraft.kind === "emoji") ch[`presence/${uid}/av`] = `e:${profDraft.emoji}:${profDraft.color}`;
  else if (profDraft.kind === "photo-new") {
    const v = Date.now();
    ch[`avatars/${uid}`] = { data: profDraft.data, v };
    ch[`presence/${uid}/av`] = "p:" + v;
    try { localStorage.setItem("ss-av-" + uid, v + "|" + profDraft.data); } catch {}
  } else if (profDraft.kind === "none") { ch[`presence/${uid}/av`] = null; ch[`avatars/${uid}`] = null; }
  else { closeProfile(); return; }
  $("profileSave").disabled = true;
  try { await update(ref(db), ch); toast("Profile picture updated. ✨"); closeProfile(); }
  catch (e) { console.error(e); toast("Couldn't save your picture. Check the database rules."); }
  finally { $("profileSave").disabled = false; }
});
$("nickAvatarBtn").addEventListener("click", openProfile);
$("editDp").addEventListener("click", openProfile);

/* ---------- private 1-to-1 messages ---------- */
let dmIndex = {}, dmWith = null, dmUnsub = null, dmMsgs = {}, dmReady = false;
const convId = (a, b) => (a < b ? `${a}__${b}` : `${b}__${a}`);
const dmUnread = (e) => !!(e && e.lastFrom && e.lastFrom !== uid && (e.lastAt || 0) > (e.readAt || 0));
const nickOf = (id) => safeText(presenceData[id]?.nick || dmIndex[convId(uid, id)]?.nick || "Anonymous", 60);
const baseTitle = document.title;

function startDMs() {
  onValue(ref(db, `dmIndex/${uid}`), snap => {
    const prev = dmIndex; dmIndex = snap.val() || {};
    if (dmReady) {
      for (const [cid, e] of Object.entries(dmIndex)) {
        const before = prev[cid];
        const isNew = dmUnread(e) && (!before || (before.lastAt || 0) < (e.lastAt || 0));
        if (isNew && !(dmWith === e.with && !$("dm").hidden && !document.hidden)) toast(`💬 New private message from ${nickOf(e.with)}`);
      }
    }
    dmReady = true;
    if (dmWith) markDmRead();
    refreshDmChrome();
  });
}
function refreshDmChrome() {
  const n = Object.values(dmIndex).filter(dmUnread).length;
  $("dmBadge").hidden = !n; $("dmBadge").textContent = n > 9 ? "9+" : String(n);
  $("dmFab").setAttribute("aria-label", n ? `Private messages, ${n} unread` : "Private messages");
  document.title = n ? `(${n}) ${baseTitle}` : baseTitle;
  if ($("dm").hidden) return;
  if (dmWith) renderDmHeader(); else renderInbox();
}
function openDm() {
  if (!db || !uid) { toast("Connect Firebase first. See the README setup guide."); return; }
  closePop();
  $("dm").hidden = false; $("dmScrim").hidden = false; document.body.classList.add("dm-open");
  if (!dmWith) renderInbox();
}
function closeDm() {
  if ($("dm").hidden) return;
  stopThread();
  $("dm").hidden = true; $("dmScrim").hidden = true; document.body.classList.remove("dm-open");
}
function stopThread() { if (dmUnsub) { dmUnsub(); dmUnsub = null; } dmWith = null; dmMsgs = {}; $("dmForm").hidden = true; $("dmBack").hidden = true; }
function openThread(other) {
  if (!nickname) { toast("Pick a nickname first to send private messages."); $("nickInput").focus(); return; }
  if (!other || other === uid) return;
  openDm(); stopThread();
  dmWith = other;
  $("dmBack").hidden = false; $("dmForm").hidden = false;
  renderDmHeader();
  $("dmBody").replaceChildren(el("div", "dm-empty", "Loading…"));
  const cid = convId(uid, other);
  dmUnsub = onValue(query(ref(db, `dms/${cid}/messages`), limitToLast(150)), snap => {
    if (dmWith !== other) return;
    dmMsgs = snap.val() || {}; renderThread(); markDmRead();
  }, err => { console.error(err); $("dmBody").replaceChildren(el("div", "dm-empty", "Couldn't load this chat. Check the database rules.")); });
  $("dmInput").placeholder = `Message ${nickOf(other)}…`;
  setTimeout(() => $("dmInput").focus(), 60);
}
function markDmRead() {
  const cid = convId(uid, dmWith), e = dmIndex[cid];
  if (!e || !dmUnread(e) || $("dm").hidden || document.hidden) return;
  update(ref(db), { [`dmIndex/${uid}/${cid}/readAt`]: Math.max(Date.now(), e.lastAt || 0) }).catch(console.error);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && dmWith) markDmRead(); });

function dmAvatar(id) {
  const p = presenceData[id] || {}, st = statusOf(p), name = nickOf(id);
  const av = avatarEl(id, name, "person-av " + st); av.append(el("i", "person-dot"));
  return av;
}
function renderDmHeader() {
  const t = $("dmTitle");
  if (!dmWith) { t.replaceChildren(el("strong", "", "Private messages"), el("span", "", "1-to-1 chats, nicknames only")); return; }
  const p = presenceData[dmWith] || {}, st = statusOf(p);
  const wrap = el("div", "dm-who");
  const info = el("div", "");
  info.append(el("strong", "", nickOf(dmWith)), el("span", "dm-status " + st, st === "online" ? "Online now" : st === "away" ? "Away" : p.lastSeen ? `Last seen ${fmtAgo(p.lastSeen)}` : "Offline"));
  wrap.append(dmAvatar(dmWith), info);
  t.replaceChildren(wrap);
}
function renderThread() {
  const body = $("dmBody");
  const items = Object.entries(dmMsgs).sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
  if (!items.length) {
    body.replaceChildren(el("div", "dm-empty", `Say hi to ${nickOf(dmWith)} 👋 Only the two of you can see this chat on the site.`));
    return;
  }
  const near = body.scrollHeight - body.scrollTop - body.clientHeight < 120;
  body.replaceChildren(...items.map(([, m]) => {
    const mine = m.uid === uid;
    const b = el("div", "dm-msg" + (mine ? " mine" : ""));
    b.append(el("p", "", safeText(m.text, 1000)), el("span", "dm-time", formatTime(m.createdAt)));
    return b;
  }));
  if (near || items.length < 12) body.scrollTop = body.scrollHeight;
}
function renderInbox() {
  renderDmHeader();
  const body = $("dmBody"), out = [];
  const convs = Object.entries(dmIndex).filter(([, e]) => e && typeof e.with === "string").sort((a, b) => (b[1].lastAt || 0) - (a[1].lastAt || 0));
  const online = Object.entries(presenceData).filter(([id, p]) => id !== uid && p && typeof p.nick === "string" && statusOf(p) !== "offline");
  if (!nickname) out.push(el("div", "dm-empty", "Pick a nickname first, then tap someone to message them privately."));
  if (online.length) {
    out.push(el("div", "dm-section", "Online now · tap to chat"));
    const chips = el("div", "dm-chips");
    chips.append(...online.map(([id, p]) => personRow(id, p, true)));
    out.push(chips);
  }
  out.push(el("div", "dm-section", "Your chats"));
  if (!convs.length) out.push(el("div", "dm-empty small", "No private chats yet."));
  for (const [, e] of convs) {
    const row = el("button", "dm-conv" + (dmUnread(e) ? " unread" : "")); row.type = "button";
    const info = el("div", "dm-conv-info");
    const top = el("div", "dm-conv-top"); top.append(el("strong", "", nickOf(e.with)), el("span", "", formatTime(e.lastAt)));
    info.append(top, el("span", "dm-preview", (e.lastFrom === uid ? "You: " : "") + safeText(e.lastText || "", 120)));
    row.append(dmAvatar(e.with), info);
    if (dmUnread(e)) row.append(el("i", "dm-dot"));
    row.addEventListener("click", () => openThread(e.with));
    out.push(row);
  }
  body.replaceChildren(...out);
}
async function sendDm(text) {
  const other = dmWith; if (!other || !nickname) return false;
  const cid = convId(uid, other), mid = newKey(`dms/${cid}/messages`), now = Date.now();
  const preview = text.slice(0, 120);
  const ch = {
    [`dms/${cid}/messages/${mid}`]: { text, uid, createdAt: now },
    [`dmIndex/${uid}/${cid}/with`]: other, [`dmIndex/${uid}/${cid}/lastText`]: preview,
    [`dmIndex/${uid}/${cid}/lastAt`]: now, [`dmIndex/${uid}/${cid}/lastFrom`]: uid, [`dmIndex/${uid}/${cid}/readAt`]: now,
    [`dmIndex/${other}/${cid}/with`]: uid, [`dmIndex/${other}/${cid}/lastText`]: preview,
    [`dmIndex/${other}/${cid}/lastAt`]: now, [`dmIndex/${other}/${cid}/lastFrom`]: uid,
    [`dmIndex/${other}/${cid}/nick`]: nickname,
  };
  if (presenceData[other]?.nick) ch[`dmIndex/${uid}/${cid}/nick`] = presenceData[other].nick;
  try { await update(ref(db), ch); return true; }
  catch (e) { console.error(e); toast("Couldn't send. Check the database rules."); return false; }
}
$("dmFab").addEventListener("click", () => { if ($("dm").hidden) openDm(); else closeDm(); });
$("dmClose").addEventListener("click", closeDm);
$("dmScrim").addEventListener("click", closeDm);
$("dmBack").addEventListener("click", () => { stopThread(); renderInbox(); });
$("dmForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = $("dmInput").value.trim(); if (!v) return;
  $("dmInput").value = "";
  if (!(await sendDm(v.slice(0, 1000)))) $("dmInput").value = v;
  $("dmInput").focus();
});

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
  b.addEventListener("click", () => kind === "gif" ? openGif(a) : kind === "voice" ? a.record() : pickPhoto(f => a.add(f), "image/*", true));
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
  if (attach && attach.busy()) { toast(attach.recording() ? "Finish or cancel the voice note first." : "Hold on, the photo is still being prepared."); return false; }
  if (photoRequired && !(media && media.visuals.length)) { toast("Choose a photo or GIF first."); return false; }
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
      startPresence();
      startDMs();
      onValue(ref(db, `users/${uid}/nickname`), snap => {
        nickname = snap.val();
        if (nickname) { showNickDisplay(); setLocked(false); goOnline(); } else { showNickForm(false); setLocked(true); }
        renderAll();
      });
      const watch = (path, q) => onValue(q, snap => { state[path] = snap.val() || (path === "replies" || path === "reactions" || path === "proofs" ? {} : null); renderAll(); });
      watch("dares", query(ref(db, "dares"), limitToLast(60)));
      watch("photos", query(ref(db, "photos"), limitToLast(60)));
      watch("updates", query(ref(db, "updates"), limitToLast(60)));
      watch("chat", query(ref(db, "chat"), limitToLast(100)));
      watch("replies", ref(db, "replies"));
      watch("proofs", ref(db, "proofs"));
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

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getDatabase, ref, push, set, get, remove, update, onValue, query, limitToLast } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const $ = (id) => document.getElementById(id);
const NICK_RE = /^[A-Za-z0-9_-]{3,20}$/;
const REACTIONS = [["santa","🎅","Ho ho ho"],["laugh","😂","Funny"],["fire","🔥","Fire"],["clap","👏","Respect"],["wow","😱","No way"],["heart","❤️","Love it"]];
const EMOJIS = "🎅 🎄 🎁 ❄️ ⛄ 🦌 🔔 ⭐ 🍪 🥛 ✨ 🎉 😂 🤣 😅 😎 😱 🤫 😈 👀 🔥 👏 🙌 ❤️ 💚 💙 🙈 🤝 💪 🏆 😇 🥶".split(" ");
const SEND_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 12l16-8-6 16-2.5-6.5z" fill="currentColor"/></svg>';
const MAX_IMG = 190000; // characters of base64 JPEG kept per photo (~140 KB)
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
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closePop(); closeLightbox(); } });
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
function pickPhoto(onFile) { fileTarget = onFile; fileInput.value = ""; fileInput.click(); }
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
async function compressImage(file) {
  if (!file || !/^image\//.test(file.type)) throw new Error("Please choose an image file (JPG, PNG or WebP).");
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

function makeAttachment(previewEl) {
  let current = null, busy = false;
  const api = {
    get: () => current,
    busy: () => busy,
    clear() { current = null; draw(); },
    async add(file) {
      if (!nickname) { toast("Pick a nickname first."); return; }
      busy = true; previewEl.hidden = false;
      previewEl.replaceChildren(el("div", "attach-loading", "Preparing photo…"));
      try { current = await compressImage(file); }
      catch (e) { current = null; toast(e.message || "Couldn't use that photo."); }
      busy = false; draw();
    },
  };
  function draw() {
    if (!current) { previewEl.hidden = true; previewEl.replaceChildren(); return; }
    previewEl.hidden = false;
    const img = el("img"); img.src = current.data; img.alt = "Photo ready to post";
    const x = el("button", "attach-remove", "×"); x.type = "button"; x.setAttribute("aria-label", "Remove photo"); x.title = "Remove photo";
    x.addEventListener("click", () => api.clear());
    previewEl.replaceChildren(img, x);
  }
  return api;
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
const imgData = new Map(), imgLoading = new Map();
function loadImage(id) {
  if (imgData.has(id)) return Promise.resolve(imgData.get(id));
  if (!imgLoading.has(id)) {
    imgLoading.set(id, get(ref(db, `images/${id}`))
      .then(s => { const d = s.val()?.data || null; if (d) imgData.set(id, d); return d; })
      .catch(err => { console.error(err); return null; })
      .finally(() => imgLoading.delete(id)));
  }
  return imgLoading.get(id);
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
  const img = attach && attach.get();
  if (img) {
    const imgId = newKey("images");
    changes[`images/${imgId}`] = { data: img.data, w: img.w, h: img.h, uid, createdAt: now, post: postId || id };
    post.img = imgId;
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
  if (attach.busy()) { toast("Hold on, the photo is still being prepared."); return false; }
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
  if (typeof r.img === "string") box.append(mediaBox(r.img, "small"));
  if (mine) box.append(deleteButton(`reply:${postId}:${rid}`, () => {
    const ch = { [`replies/${postId}/${rid}`]: null };
    if (typeof r.img === "string") ch[`images/${r.img}`] = null;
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
  form.append(emojiButton(input), photoButton(attach), input, send);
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
  card.classList.toggle("has-photo", typeof item.img === "string");
  p.who.textContent = safeText(item.alias || "Anonymous", 40);
  if (mine) p.who.append(el("em", "you-tag", "You"));
  p.time.textContent = formatTime(item.createdAt);
  p.body.textContent = safeText(item.text);
  p.body.hidden = !item.text;
  const img = typeof item.img === "string" ? item.img : null;
  if (p.img !== img) { p.img = img; p.mediaSlot.replaceChildren(...(img ? [mediaBox(img, kind === "photos" ? "large" : "")] : [])); }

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
    for (const [, r] of replies) if (typeof r.img === "string") ch[`images/${r.img}`] = null;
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

/* ---------- posting ---------- */
const dareAttach = makeAttachment($("darePreview"));
const updateAttach = makeAttachment($("updatePreview"));
const photoAttach = makeAttachment($("photoPreview"));
document.querySelectorAll(".photo-btn[data-attach]").forEach(b => {
  const a = { dare: dareAttach, update: updateAttach, photo: photoAttach }[b.dataset.attach];
  b.addEventListener("click", () => pickPhoto(f => a.add(f)));
});
acceptImages($("dareForm"), dareAttach);
acceptImages($("updateForm"), updateAttach);
acceptImages($("photoForm"), photoAttach);
// the big "Add a photo" area hides once a photo is attached
new MutationObserver(() => { $("photoDrop").hidden = !$("photoPreview").hidden; })
  .observe($("photoPreview"), { attributes: true, attributeFilter: ["hidden"] });

async function submit(path, textValue, attach, { textRequired = true, photoRequired = false } = {}) {
  const text = textValue.trim();
  const img = attach && attach.get();
  if (attach && attach.busy()) { toast("Hold on, the photo is still being prepared."); return false; }
  if (photoRequired && !img) { toast("Choose a photo first."); return false; }
  if (!text && (textRequired || !img)) { if (img) toast("Add a few words to go with your photo."); return false; }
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
  if (await submit("dares", $("dareInput").value, dareAttach)) { $("dareInput").value = ""; $("dareCount").textContent = "0 / 350"; }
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

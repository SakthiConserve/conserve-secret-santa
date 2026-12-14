import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getDatabase, ref, push, remove, update, onValue, query, limitToLast } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const $ = (id) => document.getElementById(id);
const NICK_RE = /^[A-Za-z0-9_-]{3,20}$/;
const configReady = firebaseConfig.apiKey !== "YOUR_API_KEY" &&
  firebaseConfig.projectId !== "YOUR_PROJECT_ID" &&
  firebaseConfig.databaseURL.includes(firebaseConfig.projectId);

let db, uid = null, nickname = null;

/* ---------- helpers ---------- */
let toastTimer;
const toast = (message) => {
  $("toast").textContent = message;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 2600);
};
const safeText = (value) => String(value ?? "").slice(0, 500);
const formatTime = (timestamp) => {
  if (!timestamp) return "just now";
  return new Intl.DateTimeFormat(undefined, {hour:"2-digit", minute:"2-digit"}).format(new Date(timestamp));
};
const setConnection = (message, error=false) => {
  $("connectionState").innerHTML = `<i></i> ${message}`;
  $("connectionState").classList.toggle("error", error);
};

/* Delete button: first tap arms it, second tap deletes. */
const deleteButton = (path, id) => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "delete-btn";
  btn.textContent = "Delete";
  let armed = false, timer;
  const reset = () => { armed = false; btn.classList.remove("armed"); btn.textContent = "Delete"; btn.disabled = false; };
  btn.addEventListener("click", async () => {
    if (!armed) {
      armed = true; btn.classList.add("armed"); btn.textContent = "Tap again to delete";
      timer = setTimeout(reset, 3000);
      return;
    }
    clearTimeout(timer);
    btn.disabled = true; btn.textContent = "Deleting…";
    try {
      await remove(ref(db, `${path}/${id}`));
      toast("Deleted.");
    } catch (error) {
      console.error(error);
      toast("Couldn't delete. You can only delete your own posts.");
      reset();
    }
  });
  return btn;
};

/* ---------- rendering ---------- */
const showItems = (path, items) => {
  const isDare = path === "dares";
  const feed = $(isDare ? "dareFeed" : "updateFeed");
  const entries = Object.entries(items || {}).sort((a,b) => (b[1].createdAt||0)-(a[1].createdAt||0));
  $(isDare ? "dareTotal" : "updateTotal").textContent =
    `${entries.length} ${isDare ? (entries.length === 1 ? "post" : "posts") : (entries.length === 1 ? "update" : "updates")}`;
  if (!entries.length) {
    feed.innerHTML = `<div class="empty-state">${isDare ? "The wall is waiting. Drop the first dare." : "No updates yet. Your moment could be the first."}</div>`;
    return;
  }
  feed.replaceChildren();
  entries.forEach(([id, item]) => {
    const mine = uid && item.uid === uid;
    const card = document.createElement("article");
    card.className = "feed-card" + (mine ? " mine" : "");
    const meta = document.createElement("div"); meta.className = "card-meta";
    const who = document.createElement("strong"); who.textContent = safeText(item.alias || "Anonymous");
    if (mine) { const you = document.createElement("em"); you.className = "you-tag"; you.textContent = "You"; who.append(you); }
    const time = document.createElement("span"); time.textContent = formatTime(item.createdAt);
    meta.append(who, time);
    const body = document.createElement("p"); body.textContent = safeText(item.text);
    const actions = document.createElement("div"); actions.className = "card-actions";
    const react = document.createElement("button"); react.className = "react-btn"; react.type = "button";
    react.textContent = `🎅 ${Number(item.reactions || 0)} Cheer`;
    react.title = "Reactions are display-only in this version";
    react.addEventListener("click", () => toast("Cheer reactions are coming in a later version."));
    actions.append(react);
    if (mine) actions.append(deleteButton(path, id));
    card.append(meta, body, actions);
    feed.append(card);
  });
};

const showChat = (items) => {
  const feed = $("chatFeed");
  const entries = Object.entries(items || {}).sort((a,b)=>(a[1].createdAt||0)-(b[1].createdAt||0));
  $("chatTotal").textContent = `${entries.length} ${entries.length === 1 ? "message" : "messages"}`;
  if (!entries.length) { feed.innerHTML = '<div class="empty-state">No messages yet. Break the ice.</div>'; return; }
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
  feed.replaceChildren();
  entries.forEach(([id, item]) => {
    const mine = uid && item.uid === uid;
    const bubble = document.createElement("div");
    bubble.className = "chat-bubble" + (mine ? " mine" : "");
    const name = document.createElement("div"); name.className = "chat-name";
    name.textContent = safeText(item.alias || "Anonymous") + (mine ? " · You" : "");
    const body = document.createElement("p"); body.textContent = safeText(item.text);
    const foot = document.createElement("div"); foot.className = "chat-time";
    if (mine) foot.append(deleteButton("chat", id));
    const time = document.createElement("span"); time.textContent = formatTime(item.createdAt);
    foot.append(time);
    bubble.append(name, body, foot); feed.append(bubble);
  });
  if (nearBottom || entries.length < 8) feed.scrollTop = feed.scrollHeight;
};

/* ---------- nickname ---------- */
const lockTargets = () => document.querySelectorAll(
  "#dareForm textarea, #dareForm button, #updateForm textarea, #updateForm button, #chatForm input, #chatForm button");

const setLocked = (locked) => {
  document.body.classList.toggle("no-nick", locked);
  lockTargets().forEach(el => {
    el.disabled = locked;
    if ("placeholder" in el && el.placeholder !== undefined && el.tagName !== "BUTTON") {
      el.dataset.placeholder ??= el.placeholder;
      el.placeholder = locked ? "Pick a nickname above to start posting…" : el.dataset.placeholder;
    }
  });
};

const setNickHint = (message, error=false) => {
  $("nickHint").textContent = message;
  $("nickHint").classList.toggle("error", error);
};

const showNickForm = (editing=false) => {
  $("nickForm").hidden = false;
  $("nickDisplay").hidden = true;
  $("nickCancel").hidden = !editing;
  $("nickTitle").textContent = editing ? "Change your nickname" : "Pick your nickname";
  setNickHint("3–20 characters: letters, numbers, _ or -");
  if (editing) { $("nickInput").value = nickname; $("nickInput").focus(); $("nickInput").select(); }
};

const showNickDisplay = () => {
  $("nickForm").hidden = true;
  $("nickDisplay").hidden = false;
  $("nickName").textContent = nickname;
  $("nickAvatar").textContent = nickname.charAt(0).toUpperCase();
};

$("nickForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("nickInput").value.trim();
  if (!NICK_RE.test(name)) { setNickHint("Use 3–20 letters, numbers, _ or - (no spaces).", true); return; }
  if (!db || !uid) { toast("Connect Firebase first. See the README setup guide."); return; }
  if (name === nickname) { showNickDisplay(); return; }

  const newKey = name.toLowerCase();
  const oldKey = nickname ? nickname.toLowerCase() : null;
  const changes = { [`users/${uid}/nickname`]: name };
  if (newKey !== oldKey) {
    changes[`nicknames/${newKey}`] = uid;
    if (oldKey) changes[`nicknames/${oldKey}`] = null;
  }

  $("nickSave").disabled = true;
  setNickHint("Saving…");
  try {
    await update(ref(db), changes);
    toast(`You're posting as ${name}.`);
  } catch (error) {
    console.error(error);
    const denied = /permission/i.test(`${error.code} ${error.message}`);
    setNickHint(denied ? "That nickname is already taken. Try another." : "Couldn't save. Check your Firebase rules.", true);
  } finally {
    $("nickSave").disabled = false;
  }
});
$("nickChange").addEventListener("click", () => showNickForm(true));
$("nickCancel").addEventListener("click", () => { if (nickname) showNickDisplay(); });
$("nickInput").addEventListener("input", () => setNickHint("3–20 characters: letters, numbers, _ or -"));

/* ---------- posting ---------- */
async function submit(path, textValue) {
  const text = textValue.trim();
  if (!text) return false;
  if (!db || !uid) { toast("Connect Firebase first. See the README setup guide."); return false; }
  if (!nickname) { toast("Pick a nickname first."); $("nickInput").focus(); return false; }
  try {
    await push(ref(db, path), { text, uid, alias: nickname, createdAt: Date.now() });
    toast(path === "chat" ? "Sent." : "Posted. You can delete it anytime. ✨");
    return true;
  } catch (error) {
    console.error(error); toast("Could not send. Check Firebase setup and database rules.");
    return false;
  }
}

document.querySelectorAll(".tab").forEach(tab => tab.addEventListener("click", () => {
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t === tab));
  document.querySelectorAll(".panel").forEach(p => p.classList.toggle("active", p.id === tab.dataset.panel));
}));
$("dareInput").addEventListener("input", e => $("dareCount").textContent = `${e.target.value.length} / 350`);
$("updateInput").addEventListener("input", e => $("updateCount").textContent = `${e.target.value.length} / 300`);
$("dareForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (await submit("dares", $("dareInput").value)) { $("dareInput").value = ""; $("dareCount").textContent = "0 / 350"; }
});
$("chatForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (await submit("chat", $("chatInput").value)) $("chatInput").value = "";
});
$("updateForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (await submit("updates", $("updateInput").value)) { $("updateInput").value = ""; $("updateCount").textContent = "0 / 300"; }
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
        if (nickname) { showNickDisplay(); setLocked(false); }
        else { showNickForm(false); setLocked(true); }
      });
      onValue(query(ref(db,"dares"),limitToLast(60)), snap => showItems("dares", snap.val()));
      onValue(query(ref(db,"updates"),limitToLast(60)), snap => showItems("updates", snap.val()));
      onValue(query(ref(db,"chat"),limitToLast(100)), snap => showChat(snap.val()));
    });
    signInAnonymously(auth).catch(error => {
      console.error(error); setConnection("Sign-in failed",true); toast("Enable Anonymous sign-in in Firebase Authentication.");
    });
  } catch (error) {
    console.error(error); setConnection("Configuration error",true);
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

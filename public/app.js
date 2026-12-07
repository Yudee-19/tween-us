{
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => document.querySelectorAll(s);
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const thumb = (id) => `https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg`;
  const fmt = (sec) => {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = String(sec % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
  };
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  };
  const icon = (id, size = 16) => `<svg width="${size}" height="${size}" aria-hidden="true"><use href="#i-${id}"/></svg>`;
  const hash = (s) => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
  const isNarrow = () => matchMedia("(max-width: 1099px)").matches;
  // The laptop zoom factor set in index.html (1 = not zoomed).
  const zoom = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--z")) || 1;

  // ---- Room from the URL (?r=name); make one up if missing ----
  let room = new URLSearchParams(location.search).get("r") || "";
  if (!/^[a-z0-9-]{1,40}$/.test(room)) {
    const words = ["mango", "velvet", "echo", "tidal", "lunar", "pixel", "cobalt", "honey", "static", "orbit"];
    room = words[(Math.random() * words.length) | 0] + "-" + Math.random().toString(36).slice(2, 7);
    history.replaceState(null, "", "?r=" + room);
  }
  $("#roomName").textContent = room;
  // Arrived from "Open a room" (/new): remember it, and keep the address clean for the invite link.
  const openedNew = new URLSearchParams(location.search).get("new") === "1";
  if (openedNew) history.replaceState(null, "", "?r=" + room);
  $("#gateRoom").textContent = "Room " + room;

  // ---- Who am I ----
  let myName = store.get("sq-name") || "";
  let cid = store.get("sq-cid");
  if (!/^[\w-]{8,40}$/.test(cid || "")) {
    cid = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36);
    store.set("sq-cid", cid);
  }
  // The room knows us by an id the server makes from our private key (it tells us on joining);
  // until then (or with an older server) fall back to the browser id.
  let me = null;
  const myId = () => me || cid;
  const isMe = (o) => (o?.cid ? o.cid === myId() || o.cid === cid : o?.name === myName);
  // A secret that stays in this browser: it proves you're the host of rooms you opened.
  // (Your browser id is visible to the room, so it can't prove anything on its own.)
  let hostKey = store.get("sq-key");
  if (!/^[\w-]{16,64}$/.test(hostKey || "")) {
    const b = crypto.getRandomValues(new Uint8Array(24));
    hostKey = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    store.set("sq-key", hostKey);
  }
  // The browser's timezone (e.g. "Asia/Kolkata") goes to the room for the admin's visitor counts.
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } })();
  const hello = () => send({ t: "hello", name: myName, cid, key: hostKey, tz, ...(roomPw ? { pw: roomPw } : {}) });

  // Avatar colours: you are always pink; everyone else gets a steady colour from their id.
  const TONES = ["#8CCFC9", "#A99BD6", "#C9A27A", "#C9C38A", "#9DB7E0", "#D99A8C"];
  const avColor = (o) => (isMe(o) ? "#E295B0" : TONES[hash(o?.cid || o?.name || "") % TONES.length]);
  const initial = (n) => (String(n || "?").trim()[0] || "?");
  const av = (o, cls = "") => `<span class="av ${cls}" style="background:${avColor(o)}" aria-hidden="true">${esc(initial(o?.name))}</span>`;
  // Placeholder tile colours for songs without a picture yet (Spotify songs).
  const TILE = ["#3A2C33", "#4A2A2A", "#24403A", "#2C3550", "#4A3524", "#382A30", "#4A2433", "#253A4A", "#3A3A24"];
  const tile = (key) => TILE[hash(key) % TILE.length];

  // ---- State ----
  let S = null, peers = [], hostCid = null, cohosts = [], roomHasPw = false, offset = 0, ws = null, retry = 0;
  let roomPw = ""; // the room password typed on the join screen (kept for this visit only)
  let pwNeeded = false;
  let listening = store.get("sq-listen") !== "0";
  let vol = Number(store.get("sq-vol") ?? 80);
  let player = null, playerReady = false, loadedKey = null;
  let results = [], importing = false, joined = false, soundLocked = false;
  let showHistory = false;
  let stopped = false; // the room turned us away (full); don't reconnect

  const send = (m) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };
  const pos = () => (!S?.current ? 0 : S.playing ? (Date.now() + offset - S.startedAt) / 1000 : S.pausedPos);

  let toastT;
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastT);
    toastT = setTimeout(() => t.classList.remove("show"), 2600);
  }

  // ---- Connection (opens straight away so the join screen can show the room) ----
  function setConn(on) {
    const c = $("#conn");
    c.className = "dot " + (on ? "on" : "off");
    $("#roomBtn").title = on ? "Connected. Click to copy the invite link." : "Reconnecting…";
  }
  function connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/api/room/${room}/ws`);
    ws.onopen = () => { retry = 0; setConn(true); if (joined) hello(); };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === "chatlog") { chatMsgs = []; redrawChat(m.msgs || []); return; }
      if (m.t === "chatDel") { redrawChat(chatMsgs.filter((x) => x.id !== m.id)); return; }
      if (m.t === "chat") { addChat(m.m); return; }
      if (m.t === "cur") { if (!S?.cursorsOff) onRemoteCursor(m); return; }
      if (m.t === "curClear") { remote.clear(); stopSharing(); g.clearRect(0, 0, cv.width, cv.height); return; }
      if (m.t === "typing") { if (!isMe(m)) { typers.set(m.cid, { name: m.name, until: Date.now() + 4500 }); showTyping(); } return; }
      if (m.t === "react") { floatReaction(m.e, isMe(m) ? "you" : m.name); return; }
      if (m.t === "error") { importing = false; showResults(`<p class="msg">${esc(m.text)}</p>`); toast(m.text); return; }
      if (m.t === "you") { me = m.cid || null; render(); return; }
      if (m.t === "notice") { toast(m.text); return; }
      if (m.t === "needPassword") { askPassword(m.wrong, m.wait); return; }
      // The room has a password. If we join on our own (name remembered), the room decides whether to ask;
      // if we're still on the join screen, show the password box next to the name.
      if (m.t === "pwRoom") { if (!joined) askPassword(false); return; }
      if (m.t === "kicked") { blocked("You were removed from this room", "The host removed you from this room. You can open a room of your own."); return; }
      if (m.t === "closed") { blocked("This room is closed", "The site admin closed this room. You can open a room of your own."); return; }
      if (m.t === "deleted") { blocked("This room was deleted", "The site admin deleted this room and everything in it. You can open a room of your own."); return; }
      if (m.t === "full") { blocked("This room is full", `Up to ${m.max || 20} people can be in a room at once. Try again later, or open a room of your own.`); return; }
      if (m.t === "imported") { importing = false; showResults(""); toast(`Added ${m.count} songs from “${m.name}”`); return; }
      if (m.t !== "state") return;
      offset = m.now - Date.now();
      S = m.s;
      peers = (m.peers || []).map((p) => (typeof p === "string" ? { name: p } : p));
      hostCid = m.host || null;
      cohosts = Array.isArray(m.cohosts) ? m.cohosts : [];
      roomHasPw = !!m.pw;
      dropGoneCursors();
      if (S?.cursorsOff) { remote.clear(); stopSharing(); }
      if (pwNeeded) { pwNeeded = false; closePasswordGate(); }
      render();
      sync();
    };
    ws.onclose = () => { setConn(false); if (!stopped) setTimeout(connect, Math.min(10000, 500 * 2 ** retry++)); };
  }

  // ---- Tabs (phone) ----
  let unread = 0;
  const visible = (el) => !!el && el.offsetParent !== null && getComputedStyle(el).display !== "none";
  function setTab(name) {
    document.body.dataset.tab = name;
    for (const b of $$(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.tab === name));
    if (name === "chat") clearUnread();
    if (name === "lyrics") lyr.at = -2;
    closeMenu();
  }
  function clearUnread() {
    unread = 0;
    $("#unread").hidden = true;
    const s = $("#chatScroll");
    s.scrollTop = s.scrollHeight;
  }
  $(".tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-tab]");
    if (b) setTab(b.dataset.tab);
  });
  addEventListener("resize", () => {
    if (visible($(".chat")) && unread) clearUnread();
    buildWave();
    lyr.at = -2;
  });

  // ---- Chat ----
  const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  let lastChat = null; // to group messages from the same person
  let chatMsgs = []; // what's in the log now (to redraw after a message is deleted)
  function redrawChat(list) {
    const box = $("#chatScroll"), keep = box.scrollTop, atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    $("#chatLog").innerHTML = "";
    lastChat = null;
    chatMsgs = [];
    list.forEach((x) => addChat(x, true));
    if (!atEnd) box.scrollTop = keep;
  }
  // Report by email to the Grievance Officer, with the room (and message) filled in.
  const REPORT_TO = "7.yudee@gmail.com";
  function reportHref(msg) {
    const lines = [`Room: ${location.origin}/?r=${room}`];
    if (msg) lines.push("", `Message from "${msg.name}" at ${new Date(msg.at).toISOString()}:`, `"${msg.text}"`);
    lines.push("", "What's wrong:", "");
    return `mailto:${REPORT_TO}?subject=${encodeURIComponent(`’Tween Us report: room ${room}`)}&body=${encodeURIComponent(lines.join("\n"))}`;
  }
  $("#report").href = reportHref();
  // Count Report clicks (only that one was clicked; the email itself goes from your mail app).
  $("#report").addEventListener("click", () => send({ t: "report", kind: "room" }));
  // Delete (host: any message, everyone: their own) and Report, next to each message.
  const msgActs = (msg, mine) =>
    `<span class="msg-acts"><button type="button" class="ma" data-reply="${esc(msg.id)}" aria-label="Reply to this message">${icon("reply", 13)}</button>` +
    `${mine ? "" : `<a class="ma" href="${esc(reportHref(msg))}" aria-label="Report this message">${icon("flag", 13)}</a>`}` +
    `<button type="button" class="ma del${mine ? " own" : ""}" data-del="${esc(msg.id)}" aria-label="Delete this message">${icon("x", 13)}</button></span>`;
  function addChat(msg, fromLog) {
    if (!msg) return;
    chatMsgs.push(msg);
    if (chatMsgs.length > 150) chatMsgs.shift();
    const log = $("#chatLog"), box = $("#chatScroll");
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    const li = document.createElement("li");
    if (!fromLog) li.classList.add("new");
    if (msg.sys) {
      li.innerHTML = `<span class="ev">${esc(msg.text)}</span>`;
      lastChat = null;
    } else {
      const who = msg.cid || msg.name;
      const grouped = lastChat && lastChat.who === who && msg.at - lastChat.at < 3 * 60 * 1000;
      lastChat = { who, at: msg.at };
      if (msg.id) li.dataset.id = msg.id;
      const quote = msg.reply
        ? `<button type="button" class="quote" data-jump="${esc(msg.reply.id)}"><b>${esc(msg.reply.name)}</b><span>${esc(msg.reply.text)}</span></button>`
        : "";
      if (isMe(msg)) {
        li.innerHTML = `<div class="mine-wrap">${grouped && !quote ? "" : `<span class="meta-line">${esc(clock(msg.at))}</span>`}${quote}<span class="brow">${msg.id ? msgActs(msg, true) : ""}<span class="bubble">${withMentions(msg.text)}</span></span></div>`;
      } else {
        const forMe = mentionsMe(msg.text) || (msg.reply && chatMsgs.some((x) => x.id === msg.reply.id && isMe(x)));
        if (forMe) li.classList.add("mentioned");
        li.innerHTML = `<div class="other-wrap">${av(msg, grouped && !quote ? "ghost" : "")}<div class="other-col">${
          grouped && !quote ? "" : `<span class="meta-line">${esc(msg.name)} · ${esc(clock(msg.at))}</span>`
        }${quote}<span class="brow"><span class="bubble">${withMentions(msg.text)}</span>${msg.id ? msgActs(msg, false) : ""}</span></div></div>`;
        typers.delete(msg.cid);
        showTyping();
        if (!fromLog && forMe) {
          mentionChime();
          if (!visible($(".chat"))) toast(msg.reply ? `${msg.name} replied to you` : `${msg.name} mentioned you`);
        } else if (!fromLog) chime();
        if (!fromLog && !visible($(".chat"))) {
          unread++;
          const b = $("#unread");
          b.textContent = unread > 9 ? "9+" : String(unread);
          b.hidden = false;
        }
      }
    }
    log.append(li);
    while (log.children.length > 150) log.firstElementChild.remove();
    $("#chatEmpty").hidden = log.children.length > 0;
    if (fromLog || nearBottom || (!msg.sys && isMe(msg))) box.scrollTop = box.scrollHeight;
  }
  $("#chatLog").addEventListener("click", (e) => {
    const del = e.target.closest("[data-del]");
    if (del) { send({ t: "delMsg", id: del.dataset.del }); return; }
    const rep = e.target.closest("[data-reply]");
    if (rep) { startReply(rep.dataset.reply); return; }
    const jump = e.target.closest("[data-jump]");
    if (jump) {
      const li = $("#chatLog").querySelector(`li[data-id="${CSS.escape(jump.dataset.jump)}"]`);
      if (!li) { toast("That message is no longer in the chat."); return; }
      li.scrollIntoView({ block: "center", behavior: "smooth" });
      li.classList.remove("flash"); void li.offsetWidth; li.classList.add("flash");
      return;
    }
    if (e.target.closest("a.ma")) { send({ t: "report", kind: "message" }); return; }
    // Touch screens have no hover: tap a message to show its buttons.
    const li = e.target.closest("li");
    if (li && e.target.closest(".bubble")) {
      const open = !li.classList.contains("acts");
      for (const x of $$("#chatLog li.acts")) x.classList.remove("acts");
      li.classList.toggle("acts", open);
    }
  });
  $("#chatForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = $("#chatIn");
    const text = inp.value.trim();
    if (!text) return;
    if (!ws || ws.readyState !== 1) { toast("Not connected. Trying again…"); return; }
    send({ t: "chat", text, ...(replyTo ? { replyTo } : {}) });
    inp.value = "";
    cancelReply();
    closeMentions();
    lastTypingSent = 0;
  });

  // ---- Replies ----
  let replyTo = null;
  function startReply(id) {
    const m = chatMsgs.find((x) => x.id === id);
    if (!m) return;
    replyTo = id;
    $("#replyName").textContent = isMe(m) ? "yourself" : m.name;
    $("#replyText").textContent = ": " + m.text.slice(0, 80);
    $("#replyBar").hidden = false;
    if (isNarrow()) setTab("chat");
    $("#chatIn").focus();
  }
  function cancelReply() { replyTo = null; $("#replyBar").hidden = true; }
  $("#replyX").addEventListener("click", () => { cancelReply(); $("#chatIn").focus(); });

  // ---- @mentions ----
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Everyone's names, longest first (so "Mia Rose" wins over "Mia").
  const mentionNames = () => [...new Set([...peers.map((p) => p.name), myName].filter(Boolean))].sort((a, b) => b.length - a.length);
  const mentionRe = (name) => new RegExp(`@${reEsc(name)}(?![\\p{L}\\p{N}_])`, "iu");
  const mentionsMe = (text) => !!myName && mentionRe(myName).test(text);
  function withMentions(text) {
    let html = esc(text);
    for (const n of mentionNames()) {
      const re = new RegExp(`@${reEsc(esc(n))}(?![\\p{L}\\p{N}_])`, "giu");
      html = html.replace(re, (m) => `<span class="mention${n.toLowerCase() === myName.toLowerCase() ? " me" : ""}">${m}</span>`);
    }
    return html;
  }
  let mentionPick = 0, mentionList = [];
  function mentionToken() {
    const inp = $("#chatIn"), upto = inp.value.slice(0, inp.selectionStart);
    const m = upto.match(/(?:^|\s)@([^\s@]{0,24})$/);
    return m ? { q: m[1].toLowerCase(), start: upto.length - m[1].length - 1 } : null;
  }
  function showMentions() {
    const t = mentionToken();
    const others = peers.filter((p) => !isMe(p));
    mentionList = t ? others.filter((p) => p.name.toLowerCase().includes(t.q)).sort((a, b) => a.name.toLowerCase().indexOf(t.q) - b.name.toLowerCase().indexOf(t.q)).slice(0, 5) : [];
    if (!mentionList.length) { closeMentions(); return; }
    mentionPick = Math.min(mentionPick, mentionList.length - 1);
    $("#mentionBox").innerHTML = mentionList.map((p, i) => `<li role="option" data-i="${i}" aria-selected="${i === mentionPick}">${av(p)}${esc(p.name)}</li>`).join("");
    $("#mentionBox").hidden = false;
  }
  function closeMentions() { $("#mentionBox").hidden = true; mentionList = []; mentionPick = 0; }
  function pickMention(i) {
    const p = mentionList[i], t = mentionToken();
    if (!p || !t) return;
    const inp = $("#chatIn"), v = inp.value, end = inp.selectionStart;
    inp.value = v.slice(0, t.start) + "@" + p.name + " " + v.slice(end);
    const at = t.start + p.name.length + 2;
    inp.setSelectionRange(at, at);
    closeMentions();
    inp.focus();
  }
  $("#mentionBox").addEventListener("pointerdown", (e) => { const li = e.target.closest("li[data-i]"); if (li) { e.preventDefault(); pickMention(Number(li.dataset.i)); } });
  $("#chatIn").addEventListener("keydown", (e) => {
    if ($("#mentionBox").hidden) { if (e.key === "Escape" && replyTo) cancelReply(); return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      mentionPick = (mentionPick + (e.key === "ArrowDown" ? 1 : -1) + mentionList.length) % mentionList.length;
      showMentions();
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      pickMention(mentionPick);
    } else if (e.key === "Escape") { e.stopPropagation(); closeMentions(); }
  });
  $("#chatIn").addEventListener("blur", () => setTimeout(closeMentions, 150));

  // ---- "Asha is typing…" ----
  const typers = new Map(); // id -> { name, until }
  let lastTypingSent = 0;
  $("#chatIn").addEventListener("input", () => {
    showMentions();
    const now = Date.now();
    if ($("#chatIn").value.trim() && now - lastTypingSent > 3000) { lastTypingSent = now; send({ t: "typing" }); }
  });
  function showTyping() {
    const now = Date.now();
    for (const [k, v] of typers) if (v.until < now) typers.delete(k);
    const names = [...typers.values()].map((v) => v.name);
    const line = $("#typingLine");
    line.hidden = !names.length;
    if (!names.length) return;
    const who = names.length === 1 ? `${names[0]} is` : names.length === 2 ? `${names[0]} and ${names[1]} are` : `${names.length} people are`;
    line.innerHTML = `<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>${esc(who)} typing…`;
  }
  setInterval(showTyping, 1000);

  // ---- Chat sound: a soft two-note pop for messages from other people ----
  // Made with Web Audio (no sound file). Browsers only allow sound after the first
  // click on the page, so the audio context starts on that click.
  let chatSound = store.get("sq-chatsound") !== "0";
  let actx = null, lastChime = 0;
  function startAudio() {
    try {
      if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === "suspended") actx.resume();
    } catch {}
  }
  document.addEventListener("pointerdown", startAudio, true);
  document.addEventListener("keydown", startAudio, true);
  function chime(force) {
    if ((!chatSound && !force) || !actx || actx.state !== "running") return;
    const now = performance.now();
    if (!force && now - lastChime < 700) return; // a burst of messages: one pop
    lastChime = now;
    const t = actx.currentTime;
    const out = actx.createGain();
    out.gain.value = 0.18;
    out.connect(actx.destination);
    [[880, 0], [1320, 0.085]].forEach(([freq, at]) => {
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = "sine";
      o.frequency.setValueAtTime(freq * 0.92, t + at);
      o.frequency.exponentialRampToValueAtTime(freq, t + at + 0.03);
      g.gain.setValueAtTime(0.0001, t + at);
      g.gain.exponentialRampToValueAtTime(1, t + at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.22);
      o.connect(g).connect(out);
      o.start(t + at);
      o.stop(t + at + 0.25);
    });
    const bell = $("#chatBell");
    bell.classList.remove("ding");
    void bell.offsetWidth;
    bell.classList.add("ding");
  }
  // Mentions and replies to you: three rising notes (still follows the message-sound switch).
  function mentionChime() {
    if (!chatSound || !actx || actx.state !== "running") return;
    const t = actx.currentTime, out = actx.createGain();
    out.gain.value = 0.2;
    out.connect(actx.destination);
    [[784, 0], [988, 0.09], [1319, 0.18]].forEach(([freq, at]) => {
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = "sine";
      o.frequency.setValueAtTime(freq, t + at);
      g.gain.setValueAtTime(0.0001, t + at);
      g.gain.exponentialRampToValueAtTime(1, t + at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.26);
      o.connect(g).connect(out);
      o.start(t + at);
      o.stop(t + at + 0.3);
    });
  }
  function showBell() {
    const b = $("#chatBell");
    b.setAttribute("aria-pressed", String(chatSound));
    b.title = `Sound for new messages: ${chatSound ? "on" : "off"}`;
  }
  showBell();
  $("#chatBell").addEventListener("click", () => {
    chatSound = !chatSound;
    store.set("sq-chatsound", chatSound ? "1" : "0");
    showBell();
    startAudio();
    if (chatSound) setTimeout(() => chime(true), 30); // a sample, so you hear what it sounds like
    toast(chatSound ? "Message sound on" : "Message sound off");
  });

  // ---- Reactions ----
  function floatReaction(e, name) {
    const layer = $("#floats");
    if (layer.childElementCount > 30) return;
    const el = document.createElement("div");
    el.className = "float";
    el.style.right = 6 + Math.random() * 40 + "%";
    el.style.setProperty("--dx", Math.round(Math.random() * 40 - 20) + "px");
    const em = document.createElement("span");
    em.className = "e";
    em.textContent = e;
    const nm = document.createElement("span");
    nm.className = "n";
    nm.textContent = name;
    el.append(em, nm);
    el.addEventListener("animationend", () => el.remove());
    layer.append(el);
  }
  $("#reacts").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-e]");
    if (!b) return;
    send({ t: "react", e: b.dataset.e });
    if (isNarrow()) toggleReacts(false);
  });
  function toggleReacts(open) {
    $("#reacts").classList.toggle("open", open);
    $("#reactToggle").setAttribute("aria-expanded", String(open));
  }
  $("#reactToggle").addEventListener("click", (e) => { e.stopPropagation(); toggleReacts(!$("#reacts").classList.contains("open")); });

  // ---- Lyrics (from LRCLIB) ----
  const lyr = { key: null, lines: [], synced: false, nudge: 0, at: -2, loading: false };
  function showNudge() { $("#lyrNudgeVal").textContent = (lyr.nudge > 0 ? "+" : "") + lyr.nudge.toFixed(1) + "s"; }
  $("#lyrEarlier").addEventListener("click", () => { lyr.nudge += 0.5; showNudge(); lyr.at = -2; });
  $("#lyrLater").addEventListener("click", () => { lyr.nudge -= 0.5; showNudge(); lyr.at = -2; });
  function lyricsMessage(text) {
    $("#lyrLines").innerHTML = "";
    $("#lyrMsg").textContent = text;
    $("#lyrMsg").hidden = false;
    $("#lyrNudge").hidden = true;
    $("#lyrSrc").hidden = true;
    $("#lyrKind").textContent = "";
  }
  function parseLrc(text) {
    const out = [];
    for (const line of String(text).split(/\r?\n/)) {
      const stamps = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
      if (!stamps.length) continue;
      const words = line.replace(/\[[^\]]*\]/g, "").trim();
      for (const s of stamps) out.push({ t: Number(s[1]) * 60 + Number(s[2]), text: words });
    }
    return out.sort((a, b) => a.t - b.t);
  }
  async function loadLyrics() {
    const c = S?.current;
    if (!c?.id || lyr.key === c.key || lyr.loading) return;
    const dur = playerReady ? player.getDuration() || 0 : 0;
    if (!dur) return; // song length helps pick the right lyrics, so wait for the video
    lyr.loading = true;
    const key = c.key;
    Object.assign(lyr, { key, lines: [], nudge: 0, at: -2 });
    showNudge();
    lyricsMessage("Looking for lyrics…");
    try {
      const url = "/api/lyrics?" + new URLSearchParams({ title: c.title, artist: c.channel || "", dur: String(Math.round(dur)) });
      let r = await fetch(url);
      if (r.status === 503 && S?.current?.key === key) { await new Promise((ok) => setTimeout(ok, 2500)); r = await fetch(url); }
      if (S?.current?.key !== key) return;
      if (r.status === 503) { lyricsMessage("The lyrics service isn't responding right now."); return; }
      if (!r.ok) { lyricsMessage("No lyrics found for this song."); return; }
      const d = await r.json();
      const synced = d.synced ? parseLrc(d.synced) : [];
      lyr.synced = synced.length > 0;
      lyr.lines = lyr.synced ? synced : String(d.plain || "").split(/\r?\n/).map((text) => ({ text }));
      $("#lyrMsg").hidden = true;
      const ol = $("#lyrLines");
      ol.className = "lyr-lines" + (lyr.synced ? "" : " plain");
      ol.innerHTML = lyr.lines.map((l) => `<li>${esc(l.text) || "♪"}</li>`).join("");
      $("#lyrBody").scrollTop = 0;
      $("#lyrNudge").hidden = !lyr.synced;
      $("#lyrKind").textContent = lyr.synced ? "synced" : "not timed";
      const src = $("#lyrSrc");
      src.hidden = false;
      src.innerHTML = `${esc(d.track)} · ${esc(d.artist)} · lyrics from <a href="https://lrclib.net" target="_blank" rel="noopener">LRCLIB</a>`;
    } catch {
      if (S?.current?.key === key) lyricsMessage("Couldn't load lyrics.");
    } finally {
      lyr.loading = false;
    }
  }
  function tickLyrics() {
    const c = S?.current;
    if (!c) { if (lyr.key) { lyr.key = null; lyricsMessage("Lyrics show here when a song is playing."); } return; }
    if (lyr.key !== c.key) {
      if (!c.id) lyricsMessage("Lyrics show here when a song is playing.");
      loadLyrics();
      return;
    }
    if (!lyr.synced || !playerReady || !visible($(".lyrics"))) return;
    const t = (player.getCurrentTime() || 0) + lyr.nudge + 0.25;
    let i = -1;
    while (i + 1 < lyr.lines.length && lyr.lines[i + 1].t <= t) i++;
    if (i === lyr.at) return;
    lyr.at = i;
    const items = $("#lyrLines").children;
    for (let k = 0; k < items.length; k++) {
      const d = k - i;
      items[k].className = d === 0 ? "on" : d === -1 ? "p1" : d === 1 ? "n1" : d === 2 ? "n2" : d === 3 ? "n3" : "";
    }
    const li = items[Math.max(0, i)];
    if (li) {
      const body = $("#lyrBody");
      body.scrollTop = li.offsetTop - body.clientHeight * 0.45 + li.offsetHeight / 2;
    }
  }
  setInterval(tickLyrics, 250);

  // ---- Up next card on the video (~15 s before the song ends) ----
  let upShownFor = null;
  function tickUpNext(dur, p) {
    const c = S?.current, next = S?.queue?.[0], card = $("#upnext");
    if (!c || !next || !dur || !S.playing) { if (!card.hidden && (!c || c.key !== upShownFor)) card.hidden = true; return; }
    if (c.key !== upShownFor && dur - p <= 15 && dur - p > 1) {
      upShownFor = c.key;
      const img = $("#upImg");
      if (next.id) { img.src = thumb(next.id); img.hidden = false; } else img.hidden = true;
      $("#upTitle").textContent = next.title;
      $("#upBy").textContent = next.by ? `added by ${next.by}` : next.channel || "";
      card.hidden = false;
      setTimeout(() => { if (upShownFor === c.key) card.hidden = true; }, 12000);
    }
  }
  $("#upClose").addEventListener("click", () => { $("#upnext").hidden = true; });

  // ---- YouTube player ----
  function loadYT() {
    if (window.YT || document.querySelector('script[src*="iframe_api"]')) return;
    window.onYouTubeIframeAPIReady = () => {
      player = new YT.Player("yt", {
        width: "100%",
        height: "100%",
        playerVars: { controls: 0, disablekb: 1, rel: 0, playsinline: 1, iv_load_policy: 3 },
        events: {
          onReady: () => { playerReady = true; applySound(); sync(); },
          onStateChange: (e) => { if (e.data === YT.PlayerState.ENDED && S?.current) send({ t: "ended", key: S.current.key }); },
          onError: () => {
            if (!S?.current) return;
            toast(`Skipped "${S.current.title}": it can't be played here`);
            send({ t: "ended", key: S.current.key, err: true });
          },
        },
      });
    };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    document.head.append(s);
  }
  function applySound() {
    const btn = $("#soundBtn");
    btn.setAttribute("aria-pressed", String(listening));
    $("#unmute").hidden = !(soundLocked && listening && playerReady);
    if (!playerReady) return;
    player.setVolume(vol);
    listening && !soundLocked ? player.unMute() : player.mute();
  }

  // Keep the local player in step with the room's clock.
  function sync() {
    if (!playerReady || !joined) return;
    const c = S?.current;
    if (!c || !c.id) {
      if (loadedKey) { player.stopVideo(); loadedKey = null; }
      return;
    }
    const p = pos();
    if (loadedKey !== c.key) {
      loadedKey = c.key;
      S.playing ? player.loadVideoById(c.id, p) : player.cueVideoById(c.id, p);
      buildWave();
      return;
    }
    const st = player.getPlayerState();
    const t = player.getCurrentTime() || 0;
    if (S.playing) {
      if (st === 0) return;
      if (Math.abs(t - p) > 2.5) player.seekTo(p, true);
      if (st !== 1 && st !== 3) player.playVideo();
    } else {
      if (st === 1 || st === 3) player.pauseVideo();
      if (st === 2 && Math.abs(t - p) > 1) player.seekTo(p, true);
    }
  }

  // ---- Waveform seek bar (a decorative shape per song; the fill is real progress) ----
  let waveFor = null, waveLit = -1;
  function buildWave() {
    const bars = $("#waveBars");
    const w = bars.clientWidth;
    if (!w) return;
    const n = Math.max(20, Math.floor(w / 5));
    const seed = S?.current?.id || "idle";
    const max = isNarrow() ? 22 : 30;
    let html = "";
    for (let i = 0; i < n; i++) {
      const h = 5 + Math.round(Math.abs(Math.sin(i * 0.61 + (hash(seed) % 7)) * Math.cos(i * 0.17 + 1)) * (max - 6) + (i % 4) * 1.2);
      html += `<span style="height:${Math.min(max, h)}px"></span>`;
    }
    bars.innerHTML = html;
    waveFor = seed + n;
    waveLit = -1;
  }
  let seeking = false;
  $("#seek").addEventListener("input", () => { seeking = true; paintWave(Number($("#seek").value) / Number($("#seek").max || 1)); $("#tNow").textContent = fmt(Number($("#seek").value)); });
  $("#seek").addEventListener("change", () => {
    seeking = false;
    if (isLocked("playback")) return;
    if (S?.current?.id) send({ t: "seek", pos: Number($("#seek").value) });
  });
  function paintWave(frac) {
    const bars = $("#waveBars").children;
    const lit = Math.round(bars.length * Math.max(0, Math.min(1, frac)));
    if (lit === waveLit) return;
    waveLit = lit;
    for (let i = 0; i < bars.length; i++) bars[i].classList.toggle("on", i < lit);
  }
  function progress() {
    const dur = playerReady && S?.current?.id ? player.getDuration() || 0 : 0;
    const p = Math.min(pos(), dur || pos());
    if (!seeking) {
      $("#tNow").textContent = fmt(p);
      const sk = $("#seek");
      sk.max = String(Math.max(1, Math.round(dur)));
      sk.value = String(Math.round(p));
      sk.disabled = !dur;
      sk.setAttribute("aria-valuetext", `${fmt(p)} of ${fmt(dur)}`);
      paintWave(dur ? p / dur : 0);
    }
    $("#tDur").textContent = fmt(dur);
    tickUpNext(dur, p);
  }
  setInterval(() => { sync(); progress(); }, 1000);

  // ---- Rendering ----
  function thumbHtml(it, cls = "qthumb") {
    return it.id
      ? `<img class="${cls}" src="${thumb(it.id)}" alt="" loading="lazy">`
      : `<span class="${cls}" style="background:${tile(it.key)}" title="From Spotify. Matched on YouTube when it's next up.">${icon("note")}</span>`;
  }
  const queueRow = (it, i, n) => `
    <li class="qrow" data-k="${esc(it.key)}">
      <span class="qlead"><span class="qnum">${i + 1}</span><button type="button" class="qgrip" aria-label="Drag to reorder ${esc(it.title)}" tabindex="-1">${icon("grip", 14)}</button></span>
      ${thumbHtml(it)}
      <span class="qtext"><b>${esc(it.title)}</b><span>${esc(it.channel)}${it.by ? ` · ${esc(it.by)}` : ""}</span></span>
      <span class="qacts">
        <button type="button" class="go" data-a="now" aria-label="Play now" title="Play now">${icon("play", 14)}</button>
        <button type="button" data-a="up" aria-label="Move up" title="Move up" ${i === 0 ? "disabled" : ""}>${icon("up")}</button>
        <button type="button" data-a="down" aria-label="Move down" title="Move down" ${i === n - 1 ? "disabled" : ""}>${icon("down")}</button>
        <button type="button" data-a="del" aria-label="Remove from queue" title="Remove">${icon("x")}</button>
      </span>
      <button type="button" class="qmore" data-a="menu" aria-label="More for ${esc(it.title)}" aria-haspopup="menu">${icon("more", 18)}</button>
    </li>`;
  const historyRow = (it) => `
    <li class="qrow" data-k="${esc(it.key)}">
      <span class="qlead"></span>
      ${thumbHtml(it)}
      <span class="qtext"><b>${esc(it.title)}</b><span>${esc(it.channel)}${it.by ? ` · ${esc(it.by)}` : ""}</span></span>
      <span class="qacts"><button type="button" class="again" data-a="readd">Add again</button></span>
    </li>`;

  let renderPending = false;
  function render() {
    if (!S) return;
    if (drag) { renderPending = true; return; } // don't rebuild the list under someone's finger
    const c = S.current;

    // Now playing
    $("#npTitle").textContent = c ? c.title : "Nothing yet";
    const meta = $("#npMeta");
    if (c) {
      const byO = { name: c.by, cid: peers.find((p) => p.name === c.by)?.cid };
      meta.innerHTML = `<span class="src">${esc(c.channel || "")}</span>${c.by ? `<span class="sep"></span><span class="by">added by ${av(byO)}<b>${esc(c.by)}</b></span>` : ""}`;
    } else meta.textContent = "Add a song and it starts playing for everyone.";
    $("#idle").hidden = !!c?.id && joined;
    $("#idleText").textContent = !c
      ? "Nothing playing yet. Search for a song or paste a playlist link to start the queue."
      : c.err || (c.id ? "Join the room to listen." : `Finding “${c.title}” on YouTube…`);
    $("#playBtn").disabled = !c?.id;
    $("#skipBtn").disabled = !c;
    $("#playBtn").innerHTML = icon(S.playing ? "pause" : "play", 24);
    $("#playBtn").setAttribute("aria-label", S.playing ? "Pause" : "Play");
    $("#eq").classList.toggle("paused", !(c && S.playing));
    $("#disc").classList.toggle("spin", !!(c && S.playing));
    document.title = c ? `${c.title} · ’Tween Us` : "’Tween Us";
    if (waveFor !== (c?.id || "idle") + $("#waveBars").childElementCount) buildWave();

    // Up next (dock)
    const nx = S.queue[0];
    $("#nextTitle").textContent = nx ? nx.title : "Nothing queued";
    $("#nextBy").textContent = nx ? (nx.by ? `added by ${nx.by}` : nx.channel) : "Add a song to keep it going";
    $("#nextThumb").innerHTML = nx?.id ? `<img src="${thumb(nx.id)}" alt="">` : icon("note", 18);
    $("#nextThumb").style.background = nx && !nx.id ? tile(nx.key) : "";

    // Queue / history
    const n = S.queue.length;
    $("#queue").innerHTML = S.queue.map((it, i) => queueRow(it, i, n)).join("");
    $("#history").innerHTML = S.history.map(historyRow).join("");
    $("#count").textContent = String(n);
    $("#count").hidden = !n || showHistory;
    $("#tabCount").textContent = String(n);
    $("#tabCount").hidden = !n;
    $("#queue").hidden = showHistory;
    $("#emptyQ").hidden = showHistory || n > 0;
    $("#history").hidden = !showHistory;
    $("#emptyH").hidden = !showHistory || S.history.length > 0;
    $("#qTitle").textContent = showHistory ? "Recently played" : "Up next";
    $("#clearBtn").hidden = showHistory || n < 2;

    // People
    const ps = [...peers].sort((a, b) => isMe(b) - isMe(a));
    const shown = ps.slice(0, 4);
    $("#avatars").innerHTML = shown.map((p) => `<span class="av" style="background:${avColor(p)}" title="${esc(p.name)}${isMe(p) ? " (you)" : ""}">${esc(initial(p.name))}</span>`).join("") +
      (ps.length > 4 ? `<span class="av more">+${ps.length - 4}</span>` : "");
    const listeningTxt = `${ps.length} listening`;
    $("#listening").textContent = listeningTxt;
    $("#mListening").textContent = ` · ${listeningTxt}`;
    $("#peopleBtn").setAttribute("aria-label", `${ps.map((p) => p.name).join(", ") || "Nobody"} in this room. Change your name`);
    $("#peers").innerHTML = ps
      .map((p) => {
        const isHost = p.cid && p.cid === hostCid;
        const isCo = p.cid && cohosts.includes(p.cid);
        const menu = canManage(p)
          ? `<button type="button" class="kick" data-cid="${esc(p.cid)}" aria-haspopup="menu" aria-label="Options for ${esc(p.name)}">${icon("more", 14)}</button>`
          : "";
        return `<li class="${isMe(p) ? "me" : ""}${menu ? " has-kick" : ""}">${av(p)}${esc(p.name)}${isMe(p) ? ` <span class="you">you</span>` : ""}${isHost ? ` <span class="hosttag">host</span>` : isCo ? ` <span class="cohosttag">co-host</span>` : ""}${menu}</li>`;
      })
      .join("");
    renderHost();

    // Join screen
    if (!$("#gate").hidden) {
      $("#gateRoom").textContent = `Room ${room} · ${listeningTxt}`;
      // Nobody has used this room yet (a new room, or a mistyped link): say so.
      const g = $("#gate");
      if (!g.classList.contains("rename") && !g.classList.contains("needpw") && !stopped) {
        const fresh = !hostCid && !c && !n && !S.history.length && !ps.length;
        $("#gateTitle").textContent = !fresh ? "You're invited to the queue" : openedNew ? "Your new room is ready" : "This is a new room";
        $("#gateText").textContent = !fresh
          ? "Pick a name so everyone knows who added what. This browser remembers you next time."
          : openedNew
            ? "Pick a name, then send the link to your friends. You'll be the host."
            : "Nobody has used it yet. Pick a name to open it, then send the link to your friends. Came here from an invite? Check the link: it may have a typo.";
        $("#gateBtn").textContent = fresh ? "Open this room" : "Join the room";
      }
      $("#gateNow").hidden = !c || $("#gate").classList.contains("rename") || stopped;
      if (c) {
        $("#gateSong").textContent = c.title;
        $("#gateBy").textContent = `${c.by ? `added by ${c.by}` : c.channel}${n ? ` · ${n} more up next` : ""}`;
        $("#gateThumb").innerHTML = c.id ? `<img src="${thumb(c.id)}" alt="">` : icon("note", 18);
      }
    }
    progress();
  }

  // ---- Room settings (gear in the top right) ----
  // The host switches locks on and off here; everyone else sees the same switches, read-only.
  let kickArmed = null, kickT = 0, chatClearArmed = 0;
  function renderHost() {
    const locks = S?.locks || {};
    const host = amHost();
    document.body.classList.toggle("is-host", host);
    const hostName = peers.find((p) => p.cid === hostCid)?.name;
    for (const b of $$("#hostBar [data-lock]")) {
      b.setAttribute("aria-checked", String(!!locks[b.dataset.lock]));
      b.setAttribute("aria-disabled", String(!host));
    }
    $("#roomCursorsBtn").setAttribute("aria-checked", String(!S?.cursorsOff));
    $("#roomCursorsBtn").setAttribute("aria-disabled", String(!host));
    showCursorsBtn();
    $("#setHostOnly").hidden = !host;
    $("#setRole").textContent = amOwner() ? "You're the host" : amCohost() ? "You're a co-host" : hostName ? `Host: ${hostName}` : "";
    $("#setSub").textContent = host
      ? "Switch a lock on and only the host and co-hosts can do that."
      : hostName ? `Only ${hostName} (and co-hosts) can change these.` : "Only the room's host can change these.";
    // Password: the host sets it; everyone sees whether there is one.
    $("#setPw").hidden = !amOwner();
    $("#pwState").textContent = roomHasPw ? "On: new people need the password to join. People already here stay in." : "Off: anyone with the link can join.";
    $("#pwSave").textContent = roomHasPw ? "Change" : "Set";
    $("#pwRemove").hidden = !roomHasPw;
    $("#pwNote").hidden = amOwner() || !roomHasPw;
    $("#pwNote").innerHTML = `${icon("lock", 13)}This room has a password`;
    // A dot on the gear while anything is locked.
    $("#setDot").hidden = !Object.values(locks).some(Boolean);
    // Show what's locked right on the controls, too.
    const pl = isLocked("playback");
    for (const id of ["#playBtn", "#skipBtn"]) $(id).classList.toggle("locked", pl);
    $("#wave").classList.toggle("locked", pl);
    $("#clearBtn").classList.toggle("locked", isLocked("clear"));
    $("#queue").classList.toggle("locked", isLocked("reorder"));
  }
  function toggleSettings(open) {
    $("#setMenu").classList.toggle("open", open);
    $("#setBtn").setAttribute("aria-expanded", String(open));
    if (open) $("#setMenu").querySelector('.set-row:not([aria-disabled="true"]), .set-action')?.focus({ preventScroll: true });
  }
  $("#setBtn").addEventListener("click", (e) => { e.stopPropagation(); toggleSettings(!$("#setMenu").classList.contains("open")); });
  $("#setMenu").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.id === "roomCursorsBtn") {
      if (!amHost()) { toast("Only the host can change this."); return; }
      send({ t: "roomCursors", on: b.getAttribute("aria-checked") !== "true" });
      return;
    }
    if (b.dataset.lock) {
      if (!amHost()) { toast("Only the host can change this."); return; }
      send({ t: "lock", what: b.dataset.lock, on: b.getAttribute("aria-checked") !== "true" });
      return;
    }
    if (b.id === "pwSave" && amOwner()) { savePassword(); return; }
    if (b.id === "pwRemove" && amOwner()) { send({ t: "setPassword", password: "" }); toast("Room password removed"); return; }
    if (b.id === "clearChat" && amHost()) {
      // Two taps, like clearing the queue.
      if (Date.now() - chatClearArmed < 3000) { send({ t: "clearChat" }); chatClearArmed = 0; b.textContent = "Clear chat for everyone"; return; }
      chatClearArmed = Date.now();
      b.textContent = "Tap again to clear the chat";
      setTimeout(() => { b.textContent = "Clear chat for everyone"; }, 3000);
    }
  });
  function savePassword() {
    const v = $("#pwIn").value.trim();
    if (v.length < 3) { toast("Use at least 3 characters for the room password."); $("#pwIn").focus(); return; }
    send({ t: "setPassword", password: v });
    $("#pwIn").value = "";
    toast(roomHasPw ? "Room password changed" : "Room password set. Share it with the people you invite.");
  }
  $("#pwIn").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); savePassword(); } });

  // ---- A person's menu (host and co-hosts): co-host, host, remove ----
  // The host can manage anyone; a co-host can only remove people who aren't the host or a co-host.
  function canManage(p) {
    if (!p.cid || isMe(p) || !amHost()) return false;
    if (amOwner()) return true;
    return p.cid !== hostCid && !cohosts.includes(p.cid);
  }
  let menuPeer = null;
  function openPeerMenu(btn, p) {
    const m = $("#peerMenu");
    menuPeer = p;
    kickArmed = null;
    const co = cohosts.includes(p.cid);
    $("#peerMenuName").textContent = p.name;
    m.querySelector('[data-p="cohost-on"]').hidden = !amOwner() || co;
    m.querySelector('[data-p="cohost-off"]').hidden = !amOwner() || !co;
    m.querySelector('[data-p="host"]').hidden = !amOwner();
    m.querySelector('[data-p="host"]').textContent = "Make host";
    m.querySelector('[data-p="kick"]').textContent = "Remove from room";
    m.hidden = false;
    const z = zoom(), r = btn.getBoundingClientRect();
    const mh = m.offsetHeight * z, mw = m.offsetWidth * z;
    m.style.left = Math.max(8, Math.min(innerWidth - mw - 8, r.right - mw)) / z + "px";
    m.style.top = (r.bottom + mh + 8 > innerHeight ? r.top - mh - 4 : r.bottom + 4) / z + "px";
    m.querySelector("button:not([hidden])").focus();
  }
  function closePeerMenu() { $("#peerMenu").hidden = true; menuPeer = null; }
  $("#peers").addEventListener("click", (e) => {
    const b = e.target.closest("button.kick");
    if (!b) return;
    const p = peers.find((x) => x.cid === b.dataset.cid);
    if (p && canManage(p)) { e.stopPropagation(); openPeerMenu(b, p); }
  });
  $("#peerMenu").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-p]");
    if (!b || !menuPeer) return;
    const p = menuPeer, a = b.dataset.p;
    // Big changes take a second tap.
    if (a === "host" || a === "kick") {
      if (kickArmed !== a + p.cid || Date.now() - kickT > 3000) {
        kickArmed = a + p.cid;
        kickT = Date.now();
        b.textContent = a === "host" ? `Tap again: ${p.name} becomes host` : `Tap again to remove ${p.name}`;
        return;
      }
    }
    if (a === "cohost-on") send({ t: "cohost", cid: p.cid, on: true });
    if (a === "cohost-off") send({ t: "cohost", cid: p.cid, on: false });
    if (a === "host") send({ t: "makeHost", cid: p.cid });
    if (a === "kick") send({ t: "kick", cid: p.cid });
    kickArmed = null;
    closePeerMenu();
  });

  // ---- Search / add ----
  function parseId(s) {
    const m = s.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/);
    return m ? m[1] : null;
  }
  const waitText = (sec) => (sec > 5400 ? `${Math.round(sec / 3600)} hours` : sec > 90 ? `${Math.round(sec / 60)} minutes` : "a minute");
  function showResults(html) { $("#results").innerHTML = html; }
  // Search results come in two kinds: "songs" (official album-art uploads) and "videos".
  // Each kind costs one YouTube search, so the other tab is only fetched when it's opened.
  let searchQ = "", searchType = "songs";
  const searchCache = {}; // { songs: [...], videos: [...] } for the current query
  function resultsHead() {
    const tab = (t, label) => `<button type="button" role="tab" data-type="${t}" aria-selected="${searchType === t}">${label}</button>`;
    return `<div class="rhead"><div class="rtabs" role="tablist" aria-label="Result type">${tab("songs", "Songs")}${tab("videos", "Videos")}</div>` +
      `<button type="button" class="ibtn" data-a="close" aria-label="Close results">${icon("x")}</button></div>`;
  }
  function renderResults() {
    showResults(
      resultsHead() +
        results.map((it, i) => `
          <div class="res${it.song ? " song" : ""}">
            <img src="${thumb(it.id)}" alt="" loading="lazy">
            <span class="qtext"><b>${esc(it.title)}</b><span>${esc(it.channel)}${it.song ? "" : searchType === "songs" ? " · video" : ""}</span></span>
            <button class="add" type="button" data-i="${i}" ${it.added ? "disabled" : ""}>${it.added ? "Added" : "Add"}</button>
          </div>`).join("")
    );
  }
  async function fetchResults(type) {
    searchType = type;
    if (searchCache[type]) { results = searchCache[type]; renderResults(); return; }
    showResults(resultsHead() + `<p class="msg">Searching ${type}…</p>`);
    const q = searchQ;
    const r = await fetch("/api/search?" + new URLSearchParams({ q, type }));
    const d = await r.json().catch(() => ({}));
    if (q !== searchQ) return; // a newer search started meanwhile
    if (r.status === 501) {
      showResults(`<p class="msg">Search isn't set up on this site yet. You can still
        <a href="https://www.youtube.com/results?search_query=${encodeURIComponent(q)}" target="_blank" rel="noopener">find it on YouTube</a> and paste the link here.</p>`);
      return;
    }
    if (r.status === 429) throw new Error(d.error === "site_limit"
      ? "Search is busy today: the site's daily YouTube search limit is used up. Paste a YouTube link instead, that always works."
      : `You've searched a lot. Try again in ${waitText(d.retry)}, or paste a YouTube link.`);
    if (!r.ok) throw new Error(/quota/i.test(d.error || "") ? "Today's YouTube search limit is used up. Paste a YouTube link instead." : "Search failed. Try again, or paste a YouTube link.");
    searchCache[type] = results = d.items || [];
    if (!results.length) {
      showResults(resultsHead() + `<p class="msg">No ${type} found for that.${type === "songs" ? " Try Videos." : ""}</p>`);
      return;
    }
    renderResults();
  }
  // src: where the song came from (search, a pasted link, or "add again" from history).
  function add(item, src) {
    send({ t: "add", src, item: { id: item.id, title: item.title, channel: item.channel } });
    toast(`Added "${item.title}"`);
  }
  async function runSearch(input) {
    const q = input.value.trim();
    if (!q) return;
    try {
      const id = parseId(q);
      const isPlaylist = /(open\.spotify\.com\/(intl-[\w-]+\/)?|spotify:)(playlist|album)[/:]/.test(q) || (/[?&]list=/.test(q) && !id);
      if (isPlaylist) {
        if (!ws || ws.readyState !== 1) throw new Error("Not connected. Try again in a moment.");
        importing = true;
        send({ t: "import", url: q });
        input.value = "";
        showResults(`<p class="msg">Importing playlist… big ones take a few seconds.</p>`);
        setTimeout(() => { importing = false; }, 30000);
        return;
      }
      if (id) {
        const r = await fetch("/api/lookup?id=" + id);
        if (r.status === 429) throw new Error(`Too many links at once. Try again in ${waitText((await r.json().catch(() => ({}))).retry)}.`);
        if (!r.ok) throw new Error("That link doesn't point to a playable YouTube video.");
        add(await r.json(), "link");
        input.value = "";
        showResults("");
        return;
      }
      searchQ = q;
      for (const k of Object.keys(searchCache)) delete searchCache[k];
      await fetchResults("songs");
    } catch (err) {
      showResults(`<p class="msg">${esc(err.message)}</p>`);
    }
  }
  for (const f of $$(".searchForm")) f.addEventListener("submit", (e) => { e.preventDefault(); runSearch(f.querySelector("input")); });
  $("#results").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.a === "close") { showResults(""); return; }
    if (b.dataset.type) {
      if (b.dataset.type !== searchType) fetchResults(b.dataset.type).catch((err) => showResults(resultsHead() + `<p class="msg">${esc(err.message)}</p>`));
      return;
    }
    const it = results[Number(b.dataset.i)];
    if (!it) return;
    add(it, "search");
    it.added = true;
    renderResults();
  });
  // "/" jumps to search; Escape closes results and menus.
  addEventListener("keydown", (e) => {
    const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName);
    if (e.key === "/" && !typing && !isNarrow()) { e.preventDefault(); $("#q").focus(); }
    if (e.key === "Escape") {
      if ($("#setMenu").classList.contains("open")) { toggleSettings(false); $("#setBtn").focus(); }
      showResults(""); closeMenu(); toggleReacts(false); closePeerMenu();
    }
  });
  document.addEventListener("click", (e) => {
    // (A button that re-drew the results is no longer on the page; that click came from inside.)
    if (e.target.isConnected && !e.target.closest("#results, .searchForm") && $("#results").innerHTML && !isNarrow()) showResults("");
    if (!e.target.closest("#rowMenu, .qmore")) closeMenu();
    if (!e.target.closest("#reacts, #reactToggle")) toggleReacts(false);
    if (!e.target.closest(".set-wrap")) toggleSettings(false);
    if (!e.target.closest("#peerMenu, #peers .kick")) closePeerMenu();
  });

  // ---- Host locks ----
  const amOwner = () => !!hostCid && hostCid === myId();
  const amCohost = () => cohosts.includes(myId());
  // Host or co-host: can lock things, remove people and manage the chat. Only the host manages roles and the password.
  const amHost = () => amOwner() || amCohost();
  const LOCK_MSG = {
    playback: "The host has locked playback, so only they can skip, seek or pause.",
    clear: "The host has locked clearing the queue.",
    reorder: "The host has locked the queue order, so only they can move or remove other people's songs.",
  };
  const isLocked = (what) => !amHost() && !!S?.locks?.[what];
  // True if allowed; otherwise says why.
  function allowed(what) {
    if (!isLocked(what)) return true;
    toast(LOCK_MSG[what]);
    return false;
  }

  // ---- Queue actions ----
  function act(a, key) {
    const it = S?.queue.find((q) => q.key === key);
    if ((a === "up" || a === "down" || a === "top") && !allowed("reorder")) return;
    if (a === "del" && it && !isMe({ cid: it.bycid }) && !allowed("reorder")) return;
    if (a === "now" && !allowed("playback")) return;
    if (a === "up" || a === "down") send({ t: "move", key, dir: a === "up" ? -1 : 1 });
    else if (a === "top") moveLocal(key, 0);
    else if (a === "now") send({ t: "playNow", key });
    else if (a === "del") send({ t: "remove", key });
    else if (a === "readd") { const it = S.history.find((h) => h.key === key); if (it) add(it, "again"); }
  }
  function listClick(e) {
    const b = e.target.closest("button[data-a]");
    const li = e.target.closest("li[data-k]");
    if (!b || !li || b.classList.contains("qgrip")) return;
    if (b.dataset.a === "menu") { openMenu(b, li.dataset.k); return; }
    act(b.dataset.a, li.dataset.k);
  }
  $("#queue").addEventListener("click", listClick);
  $("#history").addEventListener("click", listClick);
  $("#histBtn").addEventListener("click", () => {
    showHistory = !showHistory;
    $("#histBtn").setAttribute("aria-pressed", String(showHistory));
    render();
  });

  // Phone: ⋮ menu per song
  let menuKey = null;
  function openMenu(btn, key) {
    const m = $("#rowMenu");
    menuKey = key;
    const i = S.queue.findIndex((q) => q.key === key);
    m.querySelector('[data-a="top"]').hidden = i <= 0;
    m.querySelector('[data-a="up"]').hidden = i <= 0;
    m.querySelector('[data-a="down"]').hidden = i >= S.queue.length - 1;
    m.hidden = false;
    // Work in screen pixels, then convert back to the page's own (zoomed) pixels.
    const z = zoom(), r = btn.getBoundingClientRect();
    const mh = m.offsetHeight * z, mw = m.offsetWidth * z;
    m.style.left = Math.max(8, Math.min(innerWidth - mw - 8, r.right - mw)) / z + "px";
    m.style.top = (r.bottom + mh + 8 > innerHeight ? r.top - mh - 4 : r.bottom + 4) / z + "px";
    m.querySelector("button:not([hidden])").focus();
  }
  function closeMenu() { $("#rowMenu").hidden = true; menuKey = null; }
  $("#rowMenu").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-a]");
    if (b && menuKey) act(b.dataset.a, menuKey);
    closeMenu();
  });

  // Two taps to clear, so a stray click doesn't wipe a 200-song import.
  let clearArmed = 0;
  $("#clearBtn").addEventListener("click", (e) => {
    const b = e.currentTarget;
    if (!allowed("clear")) return;
    if (Date.now() - clearArmed < 3000) { send({ t: "clear" }); clearArmed = 0; b.textContent = "Clear"; return; }
    clearArmed = Date.now();
    b.textContent = "Tap again to clear";
    setTimeout(() => { b.textContent = "Clear"; }, 3000);
  });

  // ---- Drag and drop to reorder (mouse and touch, from the grip) ----
  // Pointer and getBoundingClientRect positions are screen pixels; transforms and
  // scrollTop are the page's own pixels, which the laptop zoom (--z) scales.
  let drag = null;
  function moveLocal(key, to) {
    const i = S.queue.findIndex((q) => q.key === key);
    if (i < 0 || i === to) return;
    const [it] = S.queue.splice(i, 1);
    S.queue.splice(to, 0, it);
    render();
    send({ t: "moveTo", key, to });
  }
  $("#queue").addEventListener("pointerdown", (e) => {
    const grip = e.target.closest(".qgrip");
    if (!grip || e.button > 0 || showHistory) return;
    if (!allowed("reorder")) { e.preventDefault(); return; }
    const li = grip.closest("li");
    const list = $("#queue");
    const rows = [...list.children];
    const idx = rows.indexOf(li);
    if (idx < 0) return;
    e.preventDefault();
    const rects = rows.map((r) => r.getBoundingClientRect());
    const box = $("#qScroll");
    drag = {
      li, rows, rects, idx, to: idx, key: li.dataset.k, id: e.pointerId,
      startY: e.clientY, y: e.clientY, box, startScroll: box.scrollTop,
      step: rows.length > 1 ? Math.abs(rects[Math.min(1, rows.length - 1)].top - rects[0].top) || rects[idx].height : rects[idx].height,
      raf: 0,
    };
    li.classList.add("dragging");
    list.classList.add("is-dragging");
    document.body.classList.add("grabbing");
    try { grip.setPointerCapture(e.pointerId); } catch {}
    drag.raf = requestAnimationFrame(dragFrame);
  });
  addEventListener("pointermove", (e) => { if (drag && e.pointerId === drag.id) drag.y = e.clientY; });
  addEventListener("pointerup", (e) => { if (drag && e.pointerId === drag.id) endDrag(true); });
  addEventListener("pointercancel", (e) => { if (drag && e.pointerId === drag.id) endDrag(false); });

  function dragFrame() {
    if (!drag) return;
    const d = drag, box = d.box, br = box.getBoundingClientRect();
    // Scroll the list when dragging near its top or bottom edge.
    const edge = 56;
    if (d.y < br.top + edge) box.scrollTop -= Math.ceil((br.top + edge - d.y) / 6);
    else if (d.y > br.bottom - edge) box.scrollTop += Math.ceil((d.y - (br.bottom - edge)) / 6);
    const z = zoom();
    const sd = (box.scrollTop - d.startScroll) * z;
    const dy = d.y - d.startY + sd; // screen pixels
    d.li.style.transform = `translateY(${dy / z}px)`;
    // Where would the dragged row's centre land?
    const centre = d.rects[d.idx].top + d.rects[d.idx].height / 2 + dy;
    let to = d.idx;
    for (let i = d.idx + 1; i < d.rects.length; i++) if (centre > d.rects[i].top + d.rects[i].height / 2) to = i;
    for (let i = d.idx - 1; i >= 0; i--) if (centre < d.rects[i].top + d.rects[i].height / 2) to = i;
    if (to !== d.to) {
      d.to = to;
      d.rows.forEach((r, i) => {
        if (i === d.idx) return;
        const shift = d.idx < i && i <= to ? -d.step : to <= i && i < d.idx ? d.step : 0;
        r.style.transform = shift ? `translateY(${shift / z}px)` : "";
      });
    }
    d.raf = requestAnimationFrame(dragFrame);
  }
  function endDrag(commit) {
    const d = drag;
    if (!d) return;
    cancelAnimationFrame(d.raf);
    drag = null;
    $("#queue").classList.remove("is-dragging");
    document.body.classList.remove("grabbing");
    d.li.classList.remove("dragging");
    d.rows.forEach((r) => { r.style.transform = ""; });
    if (commit && d.to !== d.idx) moveLocal(d.key, d.to);
    else if (renderPending) render();
    renderPending = false;
  }

  // ---- Controls ----
  $("#playBtn").addEventListener("click", () => allowed("playback") && send({ t: S?.playing ? "pause" : "play" }));
  $("#skipBtn").addEventListener("click", () => S?.current && allowed("playback") && send({ t: "skip", key: S.current.key }));
  $("#wave").addEventListener("pointerdown", (e) => { if (!allowed("playback")) e.preventDefault(); }, true);
  $("#soundBtn").addEventListener("click", () => {
    listening = !listening;
    store.set("sq-listen", listening ? "1" : "0");
    applySound();
  });
  $("#vol").value = vol;
  $("#vol").addEventListener("input", (e) => { vol = Number(e.target.value); store.set("sq-vol", String(vol)); applySound(); });
  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(location.href);
      toast(`Invite link copied. Room code: ${room.toUpperCase()}`);
    } catch {
      toast(location.href);
    }
  }
  $("#invite").addEventListener("click", copyInvite);
  $("#roomBtn").addEventListener("click", copyInvite);

  // ---- Live cursors (desktop only) ----
  // Your mouse position is sent up to ~12 times a second while this tab is in front, as a
  // fraction of the part of the page it's over ("zone"), so it lands on the same thing on
  // a friend's screen whatever their window size or zoom. Friends' cursors glide to each
  // update on a spring and leave a short comet tail. Nothing is saved on the server.
  const CURSOR_ZONES = ["screen", "np", "lyrics", "queue", "chat", "dock", "top"]; // checked in this order
  const zoneEl = (z) => (z === "page" ? null : $(z === "top" ? ".top" : "." + z));
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const TRAIL_MS = reduceMotion ? 0 : 550;
  let cursorsOn = store.get("sq-cursors") !== "0";
  const remote = new Map(); // cid -> cursor
  let curPending = null, curTimer = 0, curLastSent = 0, curSharing = false, curLastPos = null;
  const CUR_EVERY = 85; // ms between updates (~12 a second); the spring keeps it smooth on the other side

  function flushCursor() {
    curTimer = 0;
    if (!curPending) return;
    const { x, y } = curPending;
    curPending = null;
    if (curLastPos && Math.abs(curLastPos.x - x) < 2 && Math.abs(curLastPos.y - y) < 2) return; // didn't really move
    curLastPos = { x, y };
    curLastSent = performance.now();
    let z = "page", fx = x / innerWidth, fy = y / innerHeight;
    for (const name of CURSOR_ZONES) {
      const el = zoneEl(name);
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width && r.height && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        z = name; fx = (x - r.left) / r.width; fy = (y - r.top) / r.height;
        break;
      }
    }
    const clamp = (v) => Math.min(1, Math.max(0, v));
    send({ t: "cur", z, x: clamp(fx), y: clamp(fy) });
    curSharing = true;
  }
  function stopSharing() {
    clearTimeout(curTimer); curTimer = 0; curPending = null;
    curLastPos = null;
    if (curSharing) { curSharing = false; send({ t: "cur", off: true }); }
  }
  addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || !cursorsOn || !joined || !S || S.cursorsOff || stopped || !$("#gate").hidden || isNarrow() || document.hidden) return;
    curPending = { x: e.clientX, y: e.clientY };
    if (!curTimer) curTimer = setTimeout(flushCursor, Math.max(0, CUR_EVERY - (performance.now() - curLastSent)));
  }, { passive: true });
  document.documentElement.addEventListener("mouseleave", stopSharing);
  addEventListener("blur", stopSharing);
  document.addEventListener("visibilitychange", () => { if (document.hidden) stopSharing(); });

  function onRemoteCursor(m) {
    if (isMe(m) || !m.cid) return;
    let c = remote.get(m.cid);
    if (m.off) { if (c) c.hidden = true; return; }
    if (!c) {
      c = { cid: m.cid, name: m.name, x: 0, y: 0, vx: 0, vy: 0, trail: [], alpha: 0, lastMsg: 0, ready: false, hidden: false };
      remote.set(m.cid, c);
    }
    Object.assign(c, { name: m.name, z: m.z, fx: m.x, fy: m.y, hidden: false, lastMsg: performance.now() });
    startCursors();
  }
  function dropGoneCursors() {
    for (const cid of remote.keys()) if (!peers.some((p) => p.cid === cid)) remote.delete(cid);
  }

  const cv = $("#cursors");
  const g = cv.getContext("2d");
  let curRaf = 0, curPrev = 0;
  function startCursors() { if (!curRaf) { curPrev = performance.now(); curRaf = requestAnimationFrame(cursorFrame); } }
  function cursorFrame(now) {
    curRaf = 0;
    const dt = Math.min(now - curPrev, 34); curPrev = now;
    // Size the layer to the window in screen pixels (the page itself may be zoomed).
    const dpr = Math.min(2, devicePixelRatio || 1), z = zoom();
    if (cv.width !== Math.round(innerWidth * dpr) || cv.height !== Math.round(innerHeight * dpr)) {
      cv.width = Math.round(innerWidth * dpr); cv.height = Math.round(innerHeight * dpr);
    }
    cv.style.width = innerWidth / z + "px"; cv.style.height = innerHeight / z + "px";
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, innerWidth, innerHeight);
    const show = cursorsOn && !isNarrow();
    let busy = false;
    for (const c of remote.values()) {
      // Where is that spot on my screen?
      let tx, ty, gone = c.hidden;
      if (c.z === "page") { tx = c.fx * innerWidth; ty = c.fy * innerHeight; }
      else {
        const el = zoneEl(c.z);
        if (!visible(el)) gone = true;
        else { const r = el.getBoundingClientRect(); tx = r.left + c.fx * r.width; ty = r.top + c.fy * r.height; }
      }
      if (!gone) {
        if (!c.ready) { c.ready = true; c.x = tx; c.y = ty; c.vx = c.vy = 0; c.trail = []; }
        // Spring follow between the ~12-a-second updates.
        const s = dt / 1000, k = 190, d = 24;
        c.vx += (k * (tx - c.x) - d * c.vx) * s; c.vy += (k * (ty - c.y) - d * c.vy) * s;
        c.x += c.vx * s; c.y += c.vy * s;
      }
      // Shown while they're moving and for 3 s after; fades when idle, quickly when gone.
      const want = !gone && now - c.lastMsg < 3000 ? 1 : 0;
      const tau = want ? 140 : gone ? 120 : 420;
      c.alpha += (want - c.alpha) * (1 - Math.exp(-dt / tau));
      if (gone && c.alpha < 0.02) c.ready = false; // reappear where they are, not glide in from far away
      const last = c.trail[c.trail.length - 1];
      if (!gone && c.ready && (!last || Math.hypot(c.x - last.x, c.y - last.y) >= 1.5)) c.trail.push({ x: c.x, y: c.y, t: now });
      while (c.trail.length && now - c.trail[0].t > TRAIL_MS) c.trail.shift();
      if (show && c.alpha > 0.01) drawCursor(c, now);
      if (c.alpha > 0.01 || want) busy = true;
    }
    if (busy) curRaf = requestAnimationFrame(cursorFrame); // stops by itself when nobody's moving
  }
  const rgbOf = (hex) => { const n = parseInt(hex.slice(1), 16); return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`; };
  function drawCursor(c, now) {
    const a = c.alpha, rgb = rgbOf(avColor(c));
    // Tail: thick and bright at the head, thin and faint at the end. Flat ends so the
    // see-through pieces don't overlap into bright dots.
    const pts = c.trail;
    if (TRAIL_MS && pts.length > 2) {
      g.lineCap = "butt";
      for (let i = 1; i < pts.length; i++) {
        const life = Math.max(0, 1 - (now - pts[i].t) / TRAIL_MS);
        g.strokeStyle = `rgba(${rgb},${(life * life * 0.75 * a).toFixed(3)})`;
        g.lineWidth = 1 + 8 * Math.pow(life, 1.4);
        g.beginPath(); g.moveTo(pts[i - 1].x, pts[i - 1].y); g.lineTo(pts[i].x, pts[i].y); g.stroke();
      }
    }
    // Head: soft glow, bright core, coloured ring.
    const glow = g.createRadialGradient(c.x, c.y, 0, c.x, c.y, 18);
    glow.addColorStop(0, `rgba(${rgb},${0.55 * a})`);
    glow.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = glow; g.beginPath(); g.arc(c.x, c.y, 18, 0, Math.PI * 2); g.fill();
    g.fillStyle = `rgba(255,255,255,${0.95 * a})`; g.beginPath(); g.arc(c.x, c.y, 3.2, 0, Math.PI * 2); g.fill();
    g.strokeStyle = `rgba(${rgb},${a})`; g.lineWidth = 2; g.beginPath(); g.arc(c.x, c.y, 5.2, 0, Math.PI * 2); g.stroke();
    // Name tag.
    g.font = "600 12px Figtree, system-ui, sans-serif";
    const label = String(c.name || "Guest").slice(0, 24);
    const w = g.measureText(label).width + 16, lx = c.x + 12, ly = c.y + 12, h = 22, rr = 11;
    g.fillStyle = `rgba(${rgb},${0.95 * a})`;
    g.beginPath();
    g.moveTo(lx + rr, ly); g.lineTo(lx + w - rr, ly); g.arc(lx + w - rr, ly + rr, rr, -Math.PI / 2, Math.PI / 2);
    g.lineTo(lx + rr, ly + h); g.arc(lx + rr, ly + rr, rr, Math.PI / 2, Math.PI * 1.5); g.closePath(); g.fill();
    g.fillStyle = `rgba(22,19,26,${a})`;
    g.fillText(label, lx + 8, ly + 15);
  }

  // The switch lives in the gear menu ("Just for you"); it's this browser's own setting.
  function showCursorsBtn() {
    const roomOff = !!S?.cursorsOff;
    $("#cursorsBtn").setAttribute("aria-checked", String(cursorsOn && !roomOff));
    $("#cursorsBtn").setAttribute("aria-disabled", String(roomOff));
    $("#cursorsSub").textContent = !roomOff ? "See friends' cursors move, and share yours"
      : amHost() ? "Off for the whole room (Live cursors for everyone, above)" : "The host turned cursors off for this room";
  }
  showCursorsBtn();
  $("#cursorsBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    if (S?.cursorsOff) { toast("The host turned live cursors off for this room."); return; }
    cursorsOn = !cursorsOn;
    store.set("sq-cursors", cursorsOn ? "1" : "0");
    showCursorsBtn();
    if (!cursorsOn) { stopSharing(); g.clearRect(0, 0, cv.width, cv.height); } else startCursors();
    toast(cursorsOn ? "Live cursors on" : "Live cursors off: you won't see or share cursors");
  });

  // ---- Joining ----
  // First visit: ask for a name (that click also lets the browser play sound).
  // Later visits: join straight away, muted until the first click (browser rule).
  function join() {
    $("#gate").hidden = true;
    $("#gate").classList.remove("rename");
    if (joined) { hello(); render(); return; }
    joined = true;
    hello();
    loadYT();
    render();
  }
  $("#name").value = myName;
  // The room has a password: ask for it on the join screen (also when your name is remembered).
  function askPassword(wrong, wait) {
    pwNeeded = true;
    const btn = $("#gateBtn");
    btn.disabled = false;
    const g = $("#gate");
    g.classList.remove("rename");
    g.classList.add("needpw");
    $("#gateTitle").textContent = "This room has a password";
    $("#gateText").textContent = "Ask the person who invited you for it.";
    $("#gatePw").hidden = false;
    $("#gatePwMsg").textContent = wait ? "Too many tries. Wait a few minutes, then try again." : wrong ? "That password isn't right. Try again." : "";
    $("#gateBtn").textContent = "Join the room";
    g.hidden = false;
    const pw = $("#roomPw");
    if (wrong) pw.select();
    (myName ? pw : $("#name")).focus();
  }
  function closePasswordGate() {
    const g = $("#gate");
    if (!g.classList.contains("needpw")) return;
    g.classList.remove("needpw");
    $("#gateBtn").disabled = false;
    $("#gatePw").hidden = true;
    $("#roomPw").value = "";
    $("#gateTitle").textContent = "You're invited to the queue";
    g.hidden = true;
  }
  $("#gateForm").addEventListener("submit", (e) => {
    e.preventDefault();
    if (pwNeeded) {
      roomPw = $("#roomPw").value;
      if (!roomPw.trim()) { $("#gatePwMsg").textContent = "Type the room password."; $("#roomPw").focus(); return; }
      // Keep the join screen up until the room answers: in (the room appears) or not (it says why).
      myName = $("#name").value.trim().slice(0, 24) || "Guest";
      store.set("sq-name", myName);
      soundLocked = false;
      $("#gatePwMsg").textContent = "";
      $("#gateBtn").disabled = true;
      $("#gateBtn").textContent = "Checking…";
      if (!joined) { joined = true; loadYT(); }
      hello();
      return;
    }
    myName = $("#name").value.trim().slice(0, 24) || "Guest";
    store.set("sq-name", myName);
    soundLocked = false;
    join();
  });
  function openRename() {
    const g = $("#gate");
    g.classList.add("rename");
    $("#gateTitle").textContent = "Change your name";
    $("#gateText").textContent = "Everyone in the room sees the new name.";
    $("#gateBtn").textContent = "Save";
    $("#gateNote").hidden = true;
    $("#gateNow").hidden = true;
    g.hidden = false;
    $("#name").focus();
    $("#name").select();
  }
  $("#rename").addEventListener("click", () => { if (!stopped) openRename(); });
  $("#peopleBtn").addEventListener("click", () => { if (joined && !stopped) openRename(); });
  $("#gate").addEventListener("click", (e) => { if (e.target.id === "gate" && joined && !stopped) $("#gate").hidden = true; });

  // The room turned us away: say why, stop the music, offer a new room.
  function blocked(title, text) {
    stopped = true;
    stopSharing();
    const g = $("#gate");
    g.classList.remove("rename");
    g.classList.add("stopped");
    $("#gateTitle").textContent = title;
    $("#gateText").textContent = text;
    $("#gateNow").hidden = true;
    g.hidden = false;
    if (playerReady) player.stopVideo();
    setConn(false);
  }

  function unlockSound() {
    if (!soundLocked) return;
    soundLocked = false;
    applySound();
    sync();
  }
  document.addEventListener("pointerdown", unlockSound, true);
  document.addEventListener("keydown", unlockSound, true);
  $("#unmute").addEventListener("click", unlockSound);

  setTab("queue");
  connect();
  if (myName) {
    soundLocked = true;
    join();
  } else {
    $("#name").focus();
  }
}

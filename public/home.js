// ’Tween Us homepage: runs the live-room demos (desktop and phone), the Features lyrics loop,
// and the card wheel. Ported from the design canvas scripts. All songs and art are made up.
(() => {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const $$ = (root, s) => [...root.querySelectorAll(s)];
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const desk = document.querySelector(".home-desk");
  const phone = document.querySelector(".home-phone");
  const shown = (el) => el && getComputedStyle(el).display !== "none";

  // Original cover art, drawn in CSS (no real album covers)
  const ART = {
    monsoon: "radial-gradient(circle at 72% 28%, #F2BFD1 0 13%, rgba(242,191,209,.25) 14% 17%, transparent 18%), repeating-linear-gradient(105deg, rgba(255,255,255,.10) 0 2px, transparent 2px 13px), linear-gradient(165deg, #42567E, #1A2238 70%)",
    chai: "radial-gradient(circle at 50% 58%, #111013 0 22%, transparent 23%), conic-gradient(from 210deg at 50% 58%, #E295B0, #F6C177, #8CCFC9, #A99BD6, #E295B0)",
    train: "linear-gradient(transparent 62%, #1B1A20 62%), repeating-linear-gradient(90deg, #F6C177 0 10px, #2A2730 10px 26px), linear-gradient(#3A2A45, #E58F6A)",
    kites: "linear-gradient(135deg, transparent 45%, #F4F1FA 45% 47%, transparent 47%), linear-gradient(45deg, transparent 52%, #E295B0 52% 54%, transparent 54%), linear-gradient(160deg, #8CCFC9, #2C3550)",
    saffron: "radial-gradient(circle at 50% 115%, #F6A65A 0 34%, #C45A5A 35% 52%, #3A1E36 53%)",
    rickshaw: "radial-gradient(circle at 72% 26%, #FFD27A 0 8%, rgba(255,210,122,.2) 9% 13%, transparent 14%), radial-gradient(circle at 22% 70%, rgba(255,255,255,.5) 0 1px, transparent 2px), radial-gradient(circle at 40% 30%, rgba(255,255,255,.4) 0 1px, transparent 2px), linear-gradient(#121937, #3E2E5E)",
    velvet: "repeating-radial-gradient(circle at 50% 50%, #6A3A4C 0 7px, #3A2A31 7px 15px)",
    dust: "linear-gradient(90deg, #C9A27A 0 33%, #E295B0 33% 66%, #8CCFC9 66%), linear-gradient(#000,#000)",
  };
  for (const el of document.querySelectorAll("[data-art]")) el.style.background = ART[el.dataset.art];

  // Re-render a list only when it changed, and play the entrance animation only on items
  // that weren't there before (so older chat messages don't replay theirs).
  function renderList(el, items, html, anim) {
    const sig = items.map((i) => i.key + "|" + (i.cls || "") + "|" + (i.bg || "")).join("§");
    if (el._sig === sig) return;
    const before = el._keys || new Set();
    el._sig = sig;
    el._keys = new Set(items.map((i) => i.key));
    el.innerHTML = items.map((i) => html(i, before.has(i.key) ? "" : anim)).join("");
  }
  function setOnce(el, key, html) { if (el && el._k !== key) { el._k = key; el.innerHTML = html; } }

  const LINES = ["I wrote your name on the window glass", "the rain came down and let it pass", "but every song still sounds like you",
    "so press play, I am listening too", "the city hums in a minor key", "and the chorus brings you back to me"];
  function setLyrics(ol, t, every, big, small) {
    const k = Math.floor(t / every);
    $$(ol, "li").forEach((li, n) => {
      const o = n - 2;
      li.textContent = LINES[((k + o) % LINES.length + LINES.length) % LINES.length];
      li.style.fontSize = (o === 0 ? big : small) + "px";
      li.style.color = o === 0 ? "#E295B0" : o < 0 ? "#5E5A64" : o === 1 ? "#DAD6DD" : "#8E8994";
    });
  }
  function setWave(root, t) {
    const bars = $$(root, "[data-wave] > span");
    const el = 72 + (t % 160), played = Math.round(bars.length * el / 242);
    if (root._played !== played) {
      root._played = played;
      bars.forEach((b, i) => { b.style.background = i < played ? "#E295B0" : "#38353E"; });
    }
    const now = root.querySelector("[data-now]");
    if (now) now.textContent = Math.floor(el / 60) + ":" + String(el % 60).padStart(2, "0");
  }

  // ---------- Desktop room demo: a 22 s story ----------
  const D = desk && {
    chat: desk.querySelector("[data-chat]"), queue: desk.querySelector("[data-queue]"), lyr: desk.querySelector("[data-lyr]"),
    drag: desk.querySelector("[data-drag]"), floats: desk.querySelector("[data-floats]"), count: desk.querySelector("[data-count]"),
    reacts: $$(desk, ".rx"), frame: desk.querySelector('#demo [style*="width: 1200px"]'),
  };
  const DESK_FLOATS = {
    fire: '<span class="float" style="right: 40px; --dx: -20px">🔥</span><span class="float" style="right: 80px; --dx: 10px; animation-delay: .25s">🔥</span><span class="float" style="right: 24px; --dx: -40px; animation-delay: .5s">🔥</span>',
    cry: '<span class="float" style="right: 60px; --dx: -30px">😭</span><span class="float" style="right: 110px; --dx: 14px; animation-delay: .3s">😭</span>',
    love: '<span class="float" style="right: 46px; --dx: 18px">❤️</span><span class="float" style="right: 90px; --dx: -16px; animation-delay: .2s">❤️</span><span class="float" style="right: 130px; --dx: 6px; animation-delay: .45s">❤️</span>',
  };
  const GRIP = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.8"></circle><circle cx="15" cy="6" r="1.8"></circle><circle cx="9" cy="12" r="1.8"></circle><circle cx="15" cy="12" r="1.8"></circle><circle cx="9" cy="18" r="1.8"></circle><circle cx="15" cy="18" r="1.8"></circle></svg>';
  const DESK_DRAG = `<div class="ghost" style="position: absolute; left: 6px; right: 6px; top: 317px; z-index: 4; display: grid; grid-template-columns: 18px 52px minmax(0, 1fr); align-items: center; gap: 10px; padding: 7px 8px 7px 4px; border-radius: 12px; background: #2A2730; border: 1px solid #3A3740; box-shadow: 0 18px 40px -10px rgba(0,0,0,.85)"><span style="display: grid; place-items: center; color: #ABA6B0">${GRIP}</span><span style="width: 52px; height: 52px; border-radius: 8px; background: ${ART.rickshaw}"></span><span style="min-width: 0; display: flex; flex-direction: column; line-height: 1.3"><b style="font-size: 13px; font-weight: 600">Midnight Rickshaw</b><span style="font-size: 11.5px; color: #ABA6B0">Nalin &amp; Sol · yudee</span></span></div><svg class="cursor" width="22" height="26" viewBox="0 0 22 26"><path d="M2 1.5v19.2l5-4.6 3.3 7.4 3.4-1.5-3.3-7.2 6.8-.4z" fill="#F4F1FA" stroke="#111013" stroke-width="1.6" stroke-linejoin="round"></path></svg>`;
  const Q_BASE = [["Neon Chai", "Kavi Rao", "diyuuuu", "chai"], ["Late Train to Pune", "The Platform 4", "yudee", "train"],
    ["Saffron Skies", "Mehr", "diyuuuu", "saffron"], ["Midnight Rickshaw", "Nalin & Sol", "yudee", "rickshaw"],
    ["Velvet Hours", "Anaya Sen", "diyuuuu", "velvet"], ["Dust & Gold", "The Ghats", "yudee", "dust"]];

  function deskTick(t) {
    const c = t % 22;
    // chat
    const base = [{ ev: "diyuuuu joined the room" }, { me: 1, text: "hiii, put something good on" }, { ev: "diyuuuu added Monsoon Letters" }];
    const script = [{ at: 2, them: 1, text: "ok this song is SO good" }, { at: 5, me: 1, text: "told you 😌" }, { at: 7, ev: "diyuuuu reacted 🔥" },
      { at: 9, them: 1, text: "adding Neon Chai next" }, { at: 11, ev: "yudee added Paper Kites" }, { at: 13, me: 1, text: "chorus is coming, wait for it" },
      { at: 16, them: 1, text: "the chorus 😭😭" }, { at: 17, ev: "yudee moved Midnight Rickshaw up" }, { at: 18, ev: "yudee reacted ❤️" }];
    const msgs = base.concat(script.filter((s) => s.at <= c)).slice(-7).map((m) => ({ key: m.ev || m.text, ...m }));
    const next = script.find((s) => s.at > c && !s.ev);
    if (next && next.at - c <= 2) msgs.push({ key: "typing-" + (next.them ? "d" : "y"), typing: next.them ? "d" : "y" });
    renderList(D.chat, msgs, (m, anim) => {
      if (m.typing === "d") return `<li class="${anim}" style="align-self: flex-start; display: flex; gap: 6px; align-items: flex-end"><span style="width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; background: #8CCFC9; color: #0E2422; font-size: 10px; font-weight: 700">D</span><span class="typing" style="display: flex; gap: 4px; padding: 10px 12px; border-radius: 16px 16px 16px 5px; background: #2A2730"><i></i><i></i><i></i></span></li>`;
      if (m.typing === "y") return `<li class="${anim}" style="align-self: flex-end"><span class="typing" style="display: flex; gap: 4px; padding: 10px 12px; border-radius: 16px 16px 5px 16px; background: #3A2A31"><i></i><i></i><i></i></span></li>`;
      if (m.ev) return `<li class="${anim}" style="display: flex; flex-direction: column"><span style="align-self: center; margin: 4px 0; padding: 3px 10px; border-radius: 999px; background: #1D1B20; color: #ABA6B0; font-size: 11px">${esc(m.ev)}</span></li>`;
      if (m.me) return `<li class="${anim}" style="display: flex; flex-direction: column"><span style="align-self: flex-end; max-width: 86%; padding: 7px 12px; border-radius: 16px 16px 5px 16px; background: #3A2A31; color: #F3E3E9; font-size: 13px; line-height: 1.4">${esc(m.text)}</span></li>`;
      return `<li class="${anim}" style="display: flex; flex-direction: column"><span style="align-self: flex-start; display: flex; gap: 6px; align-items: flex-end; max-width: 90%"><span style="width: 22px; height: 22px; flex: none; border-radius: 50%; display: grid; place-items: center; background: #8CCFC9; color: #0E2422; font-size: 10px; font-weight: 700">D</span><span style="padding: 7px 12px; border-radius: 16px 16px 16px 5px; background: #2A2730; font-size: 13px; line-height: 1.4">${esc(m.text)}</span></span></li>`;
    }, "msg-in");
    // queue: Paper Kites added at 11 s, Midnight Rickshaw dragged up at 13–17 s
    const rows = Q_BASE.slice(), added = c >= 11, dragOn = c >= 13 && c < 17, moved = c >= 17;
    if (added) rows.splice(1, 0, ["Paper Kites", "Rumi Lane", "yudee", "kites"]);
    if (moved) { const i = rows.findIndex((r) => r[0] === "Midnight Rickshaw"); rows.splice(1, 0, rows.splice(i, 1)[0]); }
    renderList(D.queue, rows.map((q, i) => ({ key: q[0], n: i + 1, q, cls: dragOn && q[0] === "Midnight Rickshaw" ? "src-fade" : "",
      bg: added && q[0] === "Paper Kites" ? "rgba(226,149,176,.08)" : "transparent" })), (r, anim) =>
      `<li class="${r.cls} ${anim}" style="display: grid; grid-template-columns: 18px 52px minmax(0, 1fr); align-items: center; gap: 10px; padding: 7px 8px 7px 4px; border-radius: 12px; background: ${r.bg}"><span style="font-size: 11px; font-weight: 600; color: #8E8994; text-align: center">${r.n}</span><span style="width: 52px; height: 52px; border-radius: 8px; background: ${ART[r.q[3]]}; box-shadow: inset 0 0 0 1px rgba(255,255,255,.06)"></span><span style="min-width: 0; display: flex; flex-direction: column; line-height: 1.3"><b style="font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis">${esc(r.q[0])}</b><span style="font-size: 11.5px; color: #ABA6B0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis">${esc(r.q[1])} · ${r.q[2]}</span></span></li>`, "row-in");
    D.count.textContent = added ? "17" : "16";
    setOnce(D.drag, dragOn ? "on" : "", dragOn ? DESK_DRAG : "");
    // reactions over the video and the reaction bar
    const fire = c >= 7 && c < 10, cry = c >= 16 && c < 19, love = c >= 18 && c < 21;
    const f = fire ? "fire" : cry ? "cry" : love ? "love" : "";
    setOnce(D.floats, f, f ? DESK_FLOATS[f] : "");
    const hot = { "🔥": fire, "❤️": love, "😭": cry };
    D.reacts.forEach((r) => r.classList.toggle("hot", !!hot[r.textContent.trim()]));
    setLyrics(D.lyr, t, 3, 30, 18);
    setWave(desk, t);
  }

  // Scale the 1200 px desktop room down to fit narrower windows.
  function fitDesk() {
    if (!D || !D.frame || !shown(desk)) return;
    const avail = D.frame.parentElement.clientWidth;
    D.frame.style.zoom = Math.min(1, avail / 1226).toFixed(3);
  }

  // ---------- Phone room demo: a 24 s story (Up next, then Chat, then Lyrics) ----------
  const P = phone && {
    queue: phone.querySelector("[data-queue]"), chat: phone.querySelector("[data-chat]"), lyr: phone.querySelector("[data-lyr]"),
    floats: phone.querySelector("[data-floats]"), react: phone.querySelector("[data-react]"),
    tabs: $$(phone, "[data-tab]"), panes: $$(phone, "[data-pane]"),
  };
  const PHONE_FLOATS = {
    fire: '<span class="float" style="right: 30px; --dx: -16px">🔥</span><span class="float" style="right: 66px; --dx: 8px; animation-delay: .25s">🔥</span><span class="float" style="right: 18px; --dx: -30px; animation-delay: .5s">🔥</span>',
    love: '<span class="float" style="right: 34px; --dx: 14px">❤️</span><span class="float" style="right: 72px; --dx: -12px; animation-delay: .2s">❤️</span><span class="float" style="right: 106px; --dx: 6px; animation-delay: .45s">❤️</span>',
  };
  function phoneTick(t) {
    const c = t % 24;
    const tab = c < 8 ? "queue" : c < 16 ? "chat" : "lyrics";
    const unread = c >= 5 && c < 8 ? "2" : "";
    P.tabs.forEach((el) => {
      const on = el.dataset.tab === tab;
      el.style.background = on ? "#2C2A31" : "transparent";
      el.style.color = on ? "#F4F1FA" : "#ABA6B0";
      const b = el.querySelector("[data-badge]");
      const text = el.dataset.tab === "queue" ? (c >= 3 ? "17" : "16") : el.dataset.tab === "chat" ? unread : "";
      if (b.textContent !== text) { b.textContent = text; b.hidden = !text; b.classList.remove("badge-in"); void b.offsetWidth; if (text) b.classList.add("badge-in"); }
    });
    if (P._tab !== tab) {
      P._tab = tab;
      P.panes.forEach((el) => {
        el.hidden = el.dataset.pane !== tab;
        el.classList.remove("pane-in");
        if (!el.hidden) { void el.offsetWidth; el.classList.add("pane-in"); }
      });
    }
    // Up next
    const rows = Q_BASE.slice(), added = c >= 3, lifted = c >= 5 && c < 7, moved = c >= 7;
    if (added) rows.splice(1, 0, ["Paper Kites", "Rumi Lane", "yudee", "kites"]);
    if (moved) { const i = rows.findIndex((r) => r[0] === "Midnight Rickshaw"); rows.splice(1, 0, rows.splice(i, 1)[0]); }
    renderList(P.queue, rows.slice(0, 6).map((q, i) => {
      const fresh = (q[0] === "Paper Kites" && c >= 3 && c < 5) || (q[0] === "Midnight Rickshaw" && moved);
      return { key: q[0], n: i + 1, q, cls: lifted && q[0] === "Midnight Rickshaw" ? "lift" : "", bg: fresh ? "rgba(226,149,176,.10)" : "transparent" };
    }), (r, anim) => `<li class="qrow ${r.cls} ${anim}" style="display: grid; grid-template-columns: 16px 40px minmax(0, 1fr); align-items: center; gap: 9px; padding: 5px 6px 5px 2px; border-radius: 11px; background: ${r.bg}"><span style="font-size: 10px; font-weight: 600; color: #8E8994; text-align: center">${r.n}</span><span style="width: 40px; height: 40px; border-radius: 7px; background: ${ART[r.q[3]]}"></span><span style="min-width: 0; display: flex; flex-direction: column; line-height: 1.3"><b style="font-size: 12.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis">${esc(r.q[0])}</b><span style="font-size: 10.5px; color: #ABA6B0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis">${esc(r.q[1])} · ${r.q[2]}</span></span></li>`, "row-in");
    // Chat
    const script = [{ at: 9, them: 1, text: "ok this song is SO good" }, { at: 11, me: 1, text: "told you 😌" }, { at: 12, ev: "diyuuuu reacted 🔥" },
      { at: 14, them: 1, text: "adding Neon Chai next" }, { at: 15, me: 1, text: "chorus is coming!!" }];
    const base = [{ ev: "diyuuuu joined the room" }, { me: 1, text: "hiii, put something good on" }, { ev: "yudee moved Midnight Rickshaw up" }];
    const msgs = base.concat(script.filter((s) => s.at <= c)).slice(-6).map((m) => ({ key: m.ev || m.text, ...m }));
    const next = script.find((s) => s.at > c && !s.ev);
    if (tab === "chat" && next && next.at - c === 1) msgs.push({ key: "typing-" + (next.them ? "d" : "y"), typing: next.them ? "d" : "y" });
    renderList(P.chat, msgs, (m, anim) => {
      if (m.typing === "d") return `<li class="${anim}" style="align-self: flex-start; display: flex; gap: 5px; align-items: flex-end"><span style="width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; background: #8CCFC9; color: #0E2422; font-size: 9px; font-weight: 700">D</span><span class="typing" style="display: flex; gap: 4px; padding: 9px 11px; border-radius: 14px 14px 14px 4px; background: #2A2730"><i></i><i></i><i></i></span></li>`;
      if (m.typing === "y") return `<li class="${anim}" style="align-self: flex-end"><span class="typing" style="display: flex; gap: 4px; padding: 9px 11px; border-radius: 14px 14px 4px 14px; background: #3A2A31"><i></i><i></i><i></i></span></li>`;
      if (m.ev) return `<li class="${anim}" style="display: flex; flex-direction: column"><span style="align-self: center; padding: 2px 9px; border-radius: 999px; background: #1D1B20; color: #ABA6B0; font-size: 10px">${esc(m.ev)}</span></li>`;
      if (m.me) return `<li class="${anim}" style="display: flex; flex-direction: column"><span style="align-self: flex-end; max-width: 86%; padding: 6px 10px; border-radius: 14px 14px 4px 14px; background: #3A2A31; color: #F3E3E9; font-size: 12px; line-height: 1.4">${esc(m.text)}</span></li>`;
      return `<li class="${anim}" style="display: flex; flex-direction: column"><span style="align-self: flex-start; display: flex; gap: 5px; align-items: flex-end; max-width: 90%"><span style="width: 20px; height: 20px; flex: none; border-radius: 50%; display: grid; place-items: center; background: #8CCFC9; color: #0E2422; font-size: 9px; font-weight: 700">D</span><span style="padding: 6px 10px; border-radius: 14px 14px 14px 4px; background: #2A2730; font-size: 12px; line-height: 1.4">${esc(m.text)}</span></span></li>`;
    }, "msg-in");
    // Reactions: fire when diyuuuu reacts in chat, hearts during the lyrics
    const fire = c >= 12 && c < 15, love = c >= 19 && c < 22, f = fire ? "fire" : love ? "love" : "";
    setOnce(P.floats, f, f ? PHONE_FLOATS[f] : "");
    P.react.textContent = fire ? "🔥" : love ? "❤️" : "🙂";
    P.react.classList.toggle("hot", !!f);
    setLyrics(P.lyr, t, 2, 21, 14);
    setWave(phone, t);
  }

  // ---------- Features card: lyrics glide up a line every 2.4 s (seamless loop) ----------
  const flyrs = $$(document, "[data-flyr]");
  let fl = 1;
  function setFlyr(snap) {
    for (const ol of flyrs) {
      const h = +ol.dataset.flyr;
      ol.classList.toggle("snap", snap);
      ol.style.transition = snap ? "none" : "transform .6s cubic-bezier(.77,0,.175,1)";
      ol.style.transform = `translateY(${-(fl - 1) * h}px)`;
      $$(ol, "li").forEach((li, j) => { li.className = j === fl ? "on" : j === fl - 1 ? "p1" : j === fl + 1 ? "n1" : ""; });
    }
  }
  setFlyr(true);

  // ---------- Card wheel rises into place when the last section scrolls into view ----------
  if ("IntersectionObserver" in window && !reduce) {
    for (const wheel of document.querySelectorAll("[data-cta-wheel]")) {
      const tiles = $$(wheel, ".cta-tile");
      tiles.forEach((t) => t.classList.add("pre"));
      const io = new IntersectionObserver((es) => {
        if (es.some((e) => e.isIntersecting)) { tiles.forEach((t) => t.classList.remove("pre")); io.disconnect(); }
      }, { threshold: 0.2 });
      io.observe(wheel);
    }
  }

  // ---------- Clocks ----------
  let t = 0;
  function tick() {
    if (shown(desk)) deskTick(t); else if (shown(phone)) phoneTick(t);
  }
  tick();
  fitDesk();
  addEventListener("resize", () => { fitDesk(); tick(); });
  if (!reduce) {
    setInterval(() => { if (!document.hidden) { t++; tick(); } }, 1000);
    setInterval(() => {
      if (document.hidden) return;
      fl++;
      setFlyr(false);
      if (fl === 7) setTimeout(() => { fl = 1; setFlyr(true); }, 700); // jump back to the identical line
    }, 2400);
  }
})();

// "Join with a code": a room's code is its name (any letter case), or paste a whole invite link.
(function () {
  const roomOf = (raw) => {
    const v = String(raw || "").trim();
    const m = v.match(/[?&]r=([A-Za-z0-9-]{1,40})/);
    const name = (m ? m[1] : v.replace(/^#/, "")).toLowerCase();
    return /^[a-z0-9-]{1,40}$/.test(name) ? name : "";
  };
  for (const f of document.querySelectorAll("form.join-code")) {
    const input = f.querySelector("input"), msg = f.nextElementSibling;
    const btn = f.querySelector("button");
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const room = roomOf(input.value);
      if (!room) {
        msg.textContent = input.value.trim() ? "That doesn't look like a room code. It's like tidal-l9xei, or paste the whole link." : "Type the room code you were given.";
        input.focus();
        return;
      }
      // Only go to rooms that exist, so a typo doesn't open an empty new room.
      btn.disabled = true;
      btn.textContent = "Checking…";
      try {
        const r = await fetch("/api/room-exists?code=" + encodeURIComponent(room));
        const d = await r.json().catch(() => ({}));
        if (r.status === 429) { msg.textContent = "Too many tries. Wait a minute and try again."; return; }
        if (r.ok && !d.exists) { msg.textContent = `No room with the code ${room.toUpperCase()}. Check it with the person who invited you, or open a new room.`; input.select(); return; }
        location.href = "/?r=" + encodeURIComponent(room);
      } catch {
        location.href = "/?r=" + encodeURIComponent(room); // offline check failed: let the room page sort it out
      } finally {
        btn.disabled = false;
        btn.textContent = "Join";
      }
    });
    input.addEventListener("input", () => { msg.textContent = ""; });
    input.addEventListener("focus", () => { input.style.borderColor = "rgba(226,149,176,.6)"; });
    input.addEventListener("blur", () => { input.style.borderColor = "#38353E"; });
  }
})();

// Came back from /join with a code that doesn't exist (the no-JavaScript path).
if (new URLSearchParams(location.search).get("join") === "notfound") {
  const msg = document.querySelector(".join-code-msg");
  if (msg) msg.textContent = "No room with that code. Check it with the person who invited you, or open a new room.";
  history.replaceState(null, "", location.pathname);
}

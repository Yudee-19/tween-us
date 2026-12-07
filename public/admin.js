{
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => document.querySelectorAll(s);
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const nf = new Intl.NumberFormat();

  let toastT;
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastT);
    toastT = setTimeout(() => t.classList.remove("show"), 2600);
  }

  const api = (path, body) =>
    fetch("/api/admin/" + path, body === undefined ? { cache: "no-store" } : {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  // ---- Signing in and out ----
  function showLogin(text) {
    $("#dash").hidden = true;
    $("#topRight").hidden = true;
    $("#tabs").hidden = true;
    $("#login").hidden = false;
    $("#loginMsg").textContent = text || "";
    $("#pw").focus();
  }
  $("#login").addEventListener("submit", async (e) => {
    e.preventDefault();
    const r = await api("login", { password: $("#pw").value });
    if (r.ok) { $("#pw").value = ""; load(); return; }
    const d = await r.json().catch(() => ({}));
    $("#loginMsg").textContent =
      r.status === 429 ? "Too many tries. Wait a minute and try again." :
      r.status === 503 ? "Admin isn't set up yet: add the ADMIN_PASSWORD secret." :
      d.error === "wrong_password" ? "That password isn't right." : "Couldn't sign in. Try again.";
  });
  $("#logout").addEventListener("click", async () => { await api("logout", {}); showLogin("Signed out."); });

  // ---- Loading ----
  let D = null, filter = "all", timer = 0;
  async function load() {
    clearTimeout(timer);
    let r;
    try { r = await fetch("/api/admin/stats", { cache: "no-store" }); } catch { r = null; }
    if (!r) { $("#updated").textContent = "Offline. Retrying…"; timer = setTimeout(load, 15000); return; }
    if (r.status === 401) return showLogin();
    if (r.status === 503) return showLogin("Admin isn't set up yet: add the ADMIN_PASSWORD secret.");
    if (!r.ok) { $("#updated").textContent = "Couldn't load. Retrying…"; timer = setTimeout(load, 15000); return; }
    D = await r.json();
    $("#login").hidden = true;
    $("#dash").hidden = false;
    $("#topRight").hidden = false;
    $("#tabs").hidden = false;
    render();
    // Refresh every 15 s while the tab is visible.
    timer = setTimeout(load, 15000);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && D) load(); });
  $("#refresh").addEventListener("click", load);

  // ---- Time helpers ----
  const ago = (t) => {
    const s = Math.max(0, Math.round((D.now - t) / 1000));
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} days ago`;
  };
  const clock = (t) => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const dayName = (d) => new Date(d + "T12:00:00").toLocaleDateString([], { weekday: "short" });
  const dayLong = (d) => new Date(d + "T12:00:00").toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });

  function render() {
    const today = D.daily[D.today] || {};
    // Tiles
    $("#tRooms").textContent = nf.format(D.live.rooms);
    $("#tRoomsSub").textContent = `${nf.format(D.roomCount)} rooms stored`;
    $("#tPeople").textContent = nf.format(D.live.people);
    const used = today.quota_units || 0, pct = Math.min(100, (used / D.quotaLimit) * 100);
    $("#tQuota").textContent = `${Math.round(pct)}%`;
    $("#quotaFill").style.width = pct + "%";
    $("#quotaMeter").setAttribute("aria-valuenow", String(used));
    $("#quotaMeter").setAttribute("aria-valuetext", `${nf.format(used)} of ${nf.format(D.quotaLimit)} units`);
    $("#tQuotaSub").textContent = `${nf.format(used)} of ${nf.format(D.quotaLimit)} units · ${nf.format(today.searches || 0)} searches`;
    $(".tile.quota").classList.toggle("warn", pct >= 80);
    $("#tOpened").textContent = nf.format(today.rooms_opened || 0);
    $("#tOpenedSub").textContent = `${nf.format(today.joins || 0)} joins today`;
    $("#tPeak").textContent = nf.format(today.peak_people || 0);
    const t = new Date(D.now);
    $("#updated").textContent = `Updated ${t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}`;

    renderRooms();
    renderCharts();
    renderVisitors();
    renderSongs();
    renderProblems();
    renderEvents();
    loadJoins();
  }

  // ---- Tabs (the address remembers the open one, e.g. /admin#songs) ----
  const TABS = ["rooms", "trends", "visitors", "songs", "problems", "activity", "joins"];
  function showTab(tab) {
    if (!TABS.includes(tab)) tab = "rooms";
    for (const b of $$("#tabs [data-tab]")) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
    for (const sec of $$("[data-panel]")) sec.hidden = sec.dataset.panel !== tab;
    if (location.hash.slice(1) !== tab) history.replaceState(null, "", "#" + tab);
  }
  $("#tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) showTab(b.dataset.tab); });
  showTab(location.hash.slice(1));

  // ---- Small helpers ----
  const regionName = (() => { try { return new Intl.DisplayNames(["en"], { type: "region" }); } catch { return null; } })();
  const country = (cc) => {
    if (!/^[A-Z]{2}$/.test(cc || "") || cc === "XX") return "Unknown";
    if (cc === "T1") return "Tor network";
    let n = cc;
    try { n = regionName?.of(cc) || cc; } catch {}
    return n;
  };
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
  const json = (s, d) => { try { return JSON.parse(s || "") ?? d; } catch { return d; } };
  const TONES = ["#E295B0", "#8CCFC9", "#A99BD6", "#C9A27A", "#9DB7E0", "#D99A8C"];
  const hash = (s) => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
  const avatar = (name, i = 0, cls = "av") => `<span class="${cls}" style="background:${TONES[hash(name) % TONES.length]};z-index:${10 - i}" aria-hidden="true">${esc((String(name || "?").trim()[0] || "?").toUpperCase())}</span>`;
  const thumb = (id) => (id ? `https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg` : "");
  const DAY = 86400000, KEEP_DAYS = 30;
  const isLive = (r) => r.people > 0 && !r.closed;
  const status = (r) => (r.closed ? "closed" : isLive(r) ? "live" : "idle");
  const STATUS_TEXT = { live: "Live", idle: "Idle", closed: "Closed" };

  // ---- Rooms: list on the left, the selected room (or an overview) on the right ----
  let picked = null, roomFilter = "all", roomQ = "";
  const ROOM_NAME = /^[a-z0-9-]{1,40}$/;
  const qName = () => { const m = roomQ.match(/[?&]r=([a-z0-9-]{1,40})/); return (m ? m[1] : roomQ).trim().toLowerCase(); };

  function renderRooms() {
    const q = qName();
    const shown = D.rooms.filter((r) => (roomFilter === "all" || status(r) === roomFilter) && (!q || r.name.includes(q)));
    const live = D.rooms.filter(isLive).length;
    $("#roomCount").textContent = `${live} live · ${D.roomCount} stored`;
    const rows = shown.map((r) => {
      const st = status(r), sub = r.closed ? "Closed by you" : r.playing || "Nothing playing";
      return `<button type="button" class="room-item${picked === r.name ? " on" : ""}" data-room="${esc(r.name)}" aria-current="${picked === r.name}">
        <span class="dot ${st}" aria-hidden="true"></span>
        <span class="ri-text"><span class="ri-top"><b>${esc(r.name)}</b><span>${isLive(r) ? "now" : esc(ago(r.last_active))}</span></span>
        <span class="ri-sub">${st === "idle" && r.playing ? "Paused: " : ""}${esc(sub)}</span></span>
        <span class="ri-count${isLive(r) ? "" : " none"}">${isLive(r) ? r.people : "–"}</span></button>`;
    });
    // A room from a report link that isn't in the list (never reported here, or already gone).
    const unknown = q && ROOM_NAME.test(q) && !D.rooms.some((r) => r.name === q);
    $("#roomList").innerHTML =
      `<button type="button" class="room-item overview-item${picked ? "" : " on"}" data-room="" aria-current="${!picked}">
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/></g></svg>
        <span class="ri-text"><b>Overview</b><span class="ri-sub">All rooms at a glance</span></span></button>
      <div class="list-sep"></div>` +
      rows.join("") +
      (unknown ? `<button type="button" class="room-item" data-room="${esc(q)}"><span class="dot idle" aria-hidden="true"></span><span class="ri-text"><b>${esc(q)}</b><span class="ri-sub">Not in the list: close or delete it anyway</span></span></button>` : "") +
      (!rows.length && !unknown ? `<p class="empty">No rooms match.</p>` : "");
    renderRoomMain();
  }

  function renderRoomMain() {
    const main = $("#roomMain");
    if (!picked) { main.innerHTML = overviewHtml(); return; }
    const r = D.rooms.find((x) => x.name === picked) || { name: picked, unknown: true, people: 0, closed: 0 };
    const st = status(r), people = isLive(r) ? json(r.people_json, []) : [];
    const recent = json(r.recent_json, []);
    const evs = D.events.filter((e) => e.room === r.name).slice(0, 8);
    const num = (label, v) => `<div class="num-box"><span>${label}</span><b>${v}</b></div>`;
    main.innerHTML = `
      <div class="rm-head">
        <button type="button" class="icon-btn" data-go="overview" aria-label="Back to overview"><svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <h2>${esc(r.name)}</h2>
        ${r.unknown ? "" : `<span class="pill ${st}">${STATUS_TEXT[st]}</span>`}
        <a href="/?r=${encodeURIComponent(r.name)}" target="_blank" rel="noopener">Open room ↗</a>
        <span class="rm-acts">
          <button type="button" class="btn" data-act="${r.closed ? "reopen" : "close"}">${r.closed ? "Reopen room" : "Close room"}</button>
          <button type="button" class="btn danger-ghost" data-act="delete">Delete room</button>
        </span>
      </div>
      ${r.unknown ? `<p class="empty">This room hasn't reported to the dashboard (nobody has joined it since the dashboard started, or it was deleted). You can still close or delete it.</p>` : `
      <div class="nums">
        ${num("Listening now", isLive(r) ? r.people : 0)}
        ${num("Most at once", nf.format(r.peak || 0))}
        ${num("Songs played", nf.format(r.played || 0))}
        ${num("Chat messages", nf.format(r.messages || 0))}
        ${num("First seen", esc(ago(r.first_seen)))}
      </div>
      ${r.playing ? `<div class="np-card">
        ${r.playing_id ? `<img src="${thumb(r.playing_id)}" alt="" width="112" height="63" loading="lazy">` : `<span class="np-ph" aria-hidden="true"></span>`}
        <span class="np-text"><span class="np-label">${st === "live" ? "Now playing" : "Left off at"}</span><b title="${esc(r.playing)}">${esc(r.playing)}</b>
        <span class="np-sub">${r.queue ? `${nf.format(r.queue)} more up next` : "Nothing else queued"}${isLive(r) ? ` · host ${r.host_here ? "here" : "away"}` : ""}</span></span>
      </div>` : ""}
      <div class="rm-grid">
        <div>
          <h3>Here now <span class="sub">· ${people.length ? `${people.length} ${people.length === 1 ? "person" : "people"}` : "nobody"}</span></h3>
          <div class="people">${people.length ? people.map((p, i) => `
            <div class="person">${avatar(p.name, i)}
              <span class="p-main"><span class="p-name"><b>${esc(p.name)}</b>${p.host ? `<span class="hosttag">host</span>` : ""}</span>
              <span class="p-place">${esc(country(p.country))} · ${esc(p.tz || "timezone unknown")}</span></span>
              <span class="p-side"><span>${esc(cap(p.device) || "?")} · ${esc(p.browser || "?")}${p.tabs > 1 ? ` · ${p.tabs} tabs` : ""}</span><span class="p-since">joined ${esc(ago(p.since))}</span></span>
            </div>`).join("") : `<p class="none">Nobody is in this room right now.${r.playing && !r.closed ? " It paused itself when the last person left." : ""}</p>`}
          </div>
        </div>
        <div>
          <h3>Recently played</h3>
          <ol class="recent">${recent.length ? recent.map((h, i) => `<li><span class="rn">${i + 1}</span><span class="rt"><span title="${esc(h.title)}">${esc(h.title)}</span><small>${h.by ? `added by ${esc(h.by)}` : esc(h.channel || "")}</small></span></li>`).join("") : `<li class="none">Nothing played yet.</li>`}</ol>
          <h3>Room activity</h3>
          <ul class="rm-events">${evs.length ? evs.map((e) => eventLine(e, false)).join("") : `<li class="none">Nothing to report.</li>`}</ul>
        </div>
      </div>`}`;
  }

  function overviewHtml() {
    const live = D.rooms.filter(isLive);
    const idle = D.rooms.filter((r) => status(r) === "idle").length;
    const closed = D.rooms.filter((r) => r.closed).length;
    const soon = D.rooms
      .filter((r) => !isLive(r))
      .map((r) => ({ r, left: Math.ceil(KEEP_DAYS - (D.now - r.last_active) / DAY) }))
      .filter((x) => x.left <= 10)
      .sort((a, b) => a.left - b.left)
      .slice(0, 6);
    const latest = D.events.filter((e) => e.room && e.type !== "room_opened").slice(0, 8);
    return `
      <div class="ov-head"><h2>Overview</h2><span>Pick a room on the left, or a card below, for its details</span></div>
      <h3>Live right now <span class="sub">· ${live.length} ${live.length === 1 ? "room" : "rooms"} · ${D.live.people} ${D.live.people === 1 ? "person" : "people"}</span></h3>
      ${live.length ? `<div class="live-cards">${live.map((r) => {
        const ppl = json(r.people_json, []);
        const host = ppl.find((p) => p.host);
        return `<button type="button" class="live-card" data-room="${esc(r.name)}">
          <span class="lc-top"><span class="dot live" aria-hidden="true"></span><b>${esc(r.name)}</b><span>${r.people} listening</span></span>
          ${r.playing_id ? `<img src="${thumb(r.playing_id)}" alt="" loading="lazy">` : `<span class="np-ph" aria-hidden="true"></span>`}
          <span class="lc-np"><span class="np-label">Now playing</span><span class="lc-title">${esc(r.playing || "Nothing yet")}</span></span>
          <span class="lc-people"><span class="avs">${ppl.slice(0, 5).map((p, i) => avatar(p.name, i, "av sm")).join("")}</span><span>${host ? `Host ${esc(host.name)}` : "Host away"}</span></span>
        </button>`;
      }).join("")}</div>` : `<p class="empty">No one is listening right now.</p>`}
      <div class="ov-grid">
        <div>
          <h3>Latest across rooms</h3>
          <ul class="ov-events">${latest.length ? latest.map((e) => eventLine(e, true)).join("") : `<li class="none">Nothing yet.</li>`}</ul>
        </div>
        <div>
          <h3>Other rooms</h3>
          <div class="nums two">
            <div class="num-box"><span>Idle (nobody in)</span><b>${idle}</b></div>
            <div class="num-box"><span>Closed by you</span><b>${closed}</b></div>
          </div>
          <div class="soon">
            <span class="soon-head">Deleting soon (${KEEP_DAYS} days without activity)</span>
            ${soon.length ? soon.map((x) => `<span class="soon-row"><button type="button" class="link" data-room="${esc(x.r.name)}">${esc(x.r.name)}</button><span>${x.left <= 0 ? "today" : `${x.left} ${x.left === 1 ? "day" : "days"} left`}</span></span>`).join("") : `<span class="none">None in the next 10 days.</span>`}
          </div>
        </div>
      </div>`;
  }

  // One line of the activity feed (also used inside rooms and the overview).
  function eventLine(e, withRoom) {
    const [label, kind] = EVENTS[e.type] || [e.type, "admin"];
    let d = {};
    try { d = JSON.parse(e.detail || "{}"); } catch {}
    const extra = detailText(e.type, d);
    return `<li><span class="kind ${kind === "admin0" ? "" : kind}" aria-hidden="true"></span>
      <span class="ev-text">${esc(label)}${extra ? ` · ${esc(extra)}` : ""}${withRoom && e.room ? ` <span class="muted">in</span> <button type="button" class="link" data-room="${esc(e.room)}">${esc(e.room)}</button>` : ""}${e.n > 1 ? ` <span class="n">×${e.n}</span>` : ""}</span>
      <time datetime="${new Date(e.at).toISOString()}">${esc(ago(e.at))}</time></li>`;
  }

  function pick(name) {
    picked = name || null;
    renderRooms();
    $("#roomMain").scrollTop = 0;
    if (picked && matchMedia("(max-width: 980px)").matches) $("#roomMain").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  // Clicks anywhere in the Rooms tab: pick a room, go back, or act on the picked one.
  $('[data-panel="rooms"]').addEventListener("click", (e) => {
    const go = e.target.closest("[data-go]");
    if (go) { pick(null); return; }
    const a = e.target.closest("button[data-act]");
    if (a && picked) { act(picked, a.dataset.act, a); return; }
    const r = e.target.closest("[data-room]");
    if (r) pick(r.dataset.room);
  });
  $("#roomQ").addEventListener("input", () => { roomQ = $("#roomQ").value; if (D) renderRooms(); });
  $("#roomFilter").addEventListener("click", (e) => {
    const b = e.target.closest("[data-rf]");
    if (!b) return;
    roomFilter = b.dataset.rf;
    for (const c of $$("#roomFilter [data-rf]")) c.setAttribute("aria-pressed", String(c === b));
    if (D) renderRooms();
  });

  // Delete asks twice (a second tap within 3 s), so a slip can't wipe a room.
  let armed = null, armedT = 0;
  function needsSecondTap(btn, key) {
    if (armed === key && Date.now() - armedT < 3000) { armed = null; return false; }
    armed = key;
    armedT = Date.now();
    const old = btn.textContent;
    btn.classList.add("armed");
    btn.textContent = "Tap again to delete";
    setTimeout(() => { btn.classList.remove("armed"); btn.textContent = old; if (armed === key) armed = null; }, 3000);
    return true;
  }
  async function act(name, action, btn) {
    if (action === "delete" && needsSecondTap(btn, "del:" + name)) return;
    btn.disabled = true;
    const r = await api("room", { name, action });
    btn.disabled = false;
    if (r.status === 401) return showLogin();
    toast(r.ok ? `${action === "delete" ? "Deleted" : action === "close" ? "Closed" : "Reopened"} ${name}` : "That didn't work. Try again.");
    if (r.ok && action === "delete") picked = null;
    // Give the room a moment to report its new state.
    setTimeout(load, 800);
  }

  // ---- Bar lists (visitors, songs) ----
  function barList(el, rows, label = (r) => esc(r.v)) {
    const max = Math.max(1, ...rows.map((r) => r.n));
    el.innerHTML = rows.length
      ? rows.map((r) => `<li><span class="lbl" title="${esc(String(r.title || r.v || ""))}">${label(r)}</span><span class="val">${nf.format(r.n)}</span><span class="bar"><span style="width:${(r.n / max) * 100}%"></span></span></li>`).join("")
      : `<li class="none">Nothing yet.</li>`;
  }
  let visRange = "week";
  function renderVisitors() {
    const v = D.visitors?.[visRange];
    if (!v) return;
    $("#visTotal").textContent = `${nf.format(v.total)} joins`;
    barList($("#visCountry"), v.country, (r) => esc(country(r.v)));
    barList($("#visTz"), v.tz, (r) => esc(r.v || "Unknown"));
    barList($("#visDevice"), v.device, (r) => esc(cap(r.v) || "Unknown"));
    barList($("#visBrowser"), v.browser, (r) => esc(r.v || "Unknown"));
  }
  $("#visRange").addEventListener("click", (e) => {
    const b = e.target.closest("[data-r]");
    if (!b) return;
    visRange = b.dataset.r;
    for (const c of $$("#visRange [data-r]")) c.setAttribute("aria-pressed", String(c === b));
    if (D) renderVisitors();
  });

  const sum7 = (k) => D.days.reduce((a, d) => a + (D.daily[d]?.[k] || 0), 0);
  const songLabel = (r) => `${esc(r.title)} <small>${esc(r.channel || "")}</small>`;
  function renderSongs() {
    barList($("#topPlayed"), D.songs?.played || [], songLabel);
    barList($("#topAdded"), D.songs?.added || [], songLabel);
    barList($("#cantPlay"), D.songs?.cantPlay || [], songLabel);
    const src = [["Search", "src_search"], ["Pasted link", "src_link"], ["Added again", "src_again"], ["YouTube playlist", "src_youtube"], ["Spotify", "src_spotify"]]
      .map(([v, k]) => ({ v, n: sum7(k) }));
    barList($("#sources"), src.some((x) => x.n) ? src : []);
  }

  function renderProblems() {
    const t = D.daily[D.today] || {};
    const found = sum7("lyrics_found"), missing = sum7("lyrics_missing");
    const pct = found + missing ? Math.round((found / (found + missing)) * 100) + "%" : "–";
    const items = [
      ["Videos that can't play here", "unplayable", "skipped automatically"],
      ["Failed searches", "search_failed", "YouTube errors or quota"],
      ["Failed playlist imports", "import_failed", "see the feed for why"],
      ["Spotify songs not found", "match_failed", "skipped, no YouTube match"],
      ["Lyrics service down", "lyrics_down", "LRCLIB didn't answer"],
    ];
    $("#probs").innerHTML =
      `<div class="prob"><span class="pl">Lyrics found</span><b>${pct}</b><span class="ps">${nf.format(found)} found, ${nf.format(missing)} not found (7 days)</span></div>` +
      items.map(([label, k, note]) => {
        const week = sum7(k);
        return `<div class="prob${(t[k] || 0) > 0 ? " bad" : ""}"><span class="pl">${label}</span><b>${nf.format(t[k] || 0)}</b><span class="ps">today · ${nf.format(week)} in 7 days · ${note}</span></div>`;
      }).join("");
  }

  // ---- Join log ----
  let joinQ = "", joinT = 0;
  async function loadJoins() {
    const r = await fetch("/api/admin/joins?" + new URLSearchParams({ q: joinQ, limit: "300" }), { cache: "no-store" }).catch(() => null);
    if (!r?.ok) return;
    const { joins } = await r.json();
    $("#joinDays").textContent = `last ${D?.joinLogDays || 30} days`;
    $("#joinRows").innerHTML = joins.map((j) => `<tr>
      <td class="when" title="${esc(new Date(j.at).toLocaleString())}">${esc(clock(j.at))}</td>
      <td>${esc(j.name)}${j.host ? `<span class="hosttag">host</span>` : ""}</td>
      <td><a href="/?r=${encodeURIComponent(j.room)}" target="_blank" rel="noopener">${esc(j.room)}</a></td>
      <td>${esc(country(j.country))}</td>
      <td>${esc(j.tz || "–")}</td>
      <td>${esc(cap(j.device) || "–")}${j.browser ? `, ${esc(j.browser)}` : ""}</td></tr>`).join("");
    $("#joinsEmpty").hidden = joins.length > 0;
  }
  $("#joinFind").addEventListener("submit", (e) => e.preventDefault());
  $("#joinQ").addEventListener("input", () => {
    clearTimeout(joinT);
    joinT = setTimeout(() => { joinQ = $("#joinQ").value.trim(); loadJoins(); }, 250);
  });

  // ---- Last 7 days: one small bar chart per measure, same layout, one hue ----
  const MEASURES = [
    ["rooms_opened", "Rooms opened"],
    ["joins", "People joined"],
    ["peak_people", "Peak listeners"],
    ["songs_added", "Songs added"],
    ["played", "Songs played"],
    ["messages", "Chat messages"],
    ["searches", "YouTube searches"],
    ["limited", "Limits hit"],
    ["reports", "Report clicks"],
  ];
  // Some measures are sums of stored counters.
  const val = (d, key) => (key === "reports" ? (D.daily[d]?.report_room || 0) + (D.daily[d]?.report_message || 0) : D.daily[d]?.[key] || 0);
  function miniChart(key) {
    const W = 280, H = 96, top = 6, bottom = 16, gap = 6;
    const vals = D.days.map((d) => val(d, key));
    const max = Math.max(1, ...vals);
    const bw = (W - gap * (vals.length - 1)) / vals.length;
    let out = `<line class="base" x1="0" x2="${W}" y1="${H - bottom + 0.5}" y2="${H - bottom + 0.5}"/>`;
    vals.forEach((v, i) => {
      const x = i * (bw + gap);
      const h = v ? Math.max(3, ((H - top - bottom) * v) / max) : 0;
      const y = H - bottom - h, r = Math.min(4, bw / 2, h);
      // Rounded top only, square at the baseline.
      const path = h ? `M${x},${H - bottom}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${H - bottom}Z` : "";
      out += `<rect class="hit" x="${x - gap / 2}" y="0" width="${bw + gap}" height="${H}" tabindex="0" data-d="${D.days[i]}" data-v="${v}" aria-label="${dayLong(D.days[i])}: ${v}"/>`;
      if (path) out += `<path class="bar${i === vals.length - 1 ? " today" : ""}" d="${path}"/>`;
      out += `<text class="day" x="${x + bw / 2}" y="${H - 3}" text-anchor="middle">${i === vals.length - 1 ? "Today" : dayName(D.days[i])}</text>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(MEASURES.find((m) => m[0] === key)[1])}, last 7 days">${out}</svg>`;
  }
  function renderCharts() {
    $("#charts").innerHTML = MEASURES.map(([key, label]) => {
      const today = val(D.today, key);
      return `<div class="mini" data-k="${key}"><div class="mini-head"><span>${label}</span><b>${nf.format(today)}</b></div>${miniChart(key)}</div>`;
    }).join("");
    $("#dayTable").innerHTML =
      `<thead><tr><th>Day</th>${MEASURES.map(([, l]) => `<th class="num">${l}</th>`).join("")}<th class="num">Quota units</th></tr></thead><tbody>` +
      [...D.days].reverse().map((d) => `<tr><td>${dayLong(d)}</td>${MEASURES.map(([k]) => `<td class="num">${nf.format(val(d, k))}</td>`).join("")}<td class="num">${nf.format(D.daily[d]?.quota_units || 0)}</td></tr>`).join("") +
      "</tbody>";
  }
  // Hover / focus tooltip for the bars.
  const tip = $("#tip");
  function showTip(el) {
    const label = el.closest(".mini").querySelector(".mini-head span").textContent;
    tip.innerHTML = `${esc(dayLong(el.dataset.d))}<br>${esc(label)}: <b>${nf.format(Number(el.dataset.v))}</b>`;
    tip.hidden = false;
    const r = el.getBoundingClientRect(), tr = tip.getBoundingClientRect();
    tip.style.left = Math.max(8, Math.min(innerWidth - tr.width - 8, r.left + r.width / 2 - tr.width / 2)) + "px";
    tip.style.top = Math.max(8, r.top - tr.height - 6) + "px";
  }
  $("#charts").addEventListener("pointerover", (e) => { if (e.target.classList?.contains("hit")) showTip(e.target); });
  $("#charts").addEventListener("pointerout", (e) => { if (e.target.classList?.contains("hit")) tip.hidden = true; });
  $("#charts").addEventListener("focusin", (e) => { if (e.target.classList?.contains("hit")) showTip(e.target); });
  $("#charts").addEventListener("focusout", () => { tip.hidden = true; });

  // ---- Events feed ----
  const EVENTS = {
    room_opened: ["Room opened", "admin0"],
    host_lock: ["Host changed a lock", "mod"],
    host_removed_person: ["Host removed someone", "mod"],
    message_deleted: ["Message deleted", "mod"],
    chat_cleared: ["Host cleared the chat", "mod"],
    room_full: ["Room full, someone turned away", "limit"],
    person_limited: ["Someone hit a rate limit", "limit"],
    ip_limited: ["A visitor hit a limit", "limit"],
    room_match_limit: ["Room used its 40 Spotify matches", "limit"],
    youtube_quota_used_up: ["YouTube quota used up", "limit"],
    room_deleted: ["Room deleted after 30 days", "admin"],
    admin_closed_room: ["You closed a room", "admin"],
    admin_reopened_room: ["You reopened a room", "admin"],
    admin_deleted_room: ["You deleted a room", "admin"],
    admin_login_failed: ["Wrong admin password tried", "admin"],
    report_clicked: ["Someone opened a Report email", "mod"],
    import_failed: ["A playlist import failed", "limit"],
  };
  const LOCKS = { playback: "playback", clear: "clearing", reorder: "queue order" };
  function detailText(type, d) {
    if (type === "host_lock") return `${d.on ? "locked" : "unlocked"} ${LOCKS[d.what] || d.what}`;
    if (type === "person_limited") return d.what ? `on ${d.what}` : "";
    if (type === "ip_limited") return d.what ? `on ${d.what}` : "";
    if (type === "message_deleted") return d.by === "host" ? "by the host" : "by its author";
    if (type === "report_clicked") return d.kind === "message" ? "about a message" : "about the room";
    if (type === "import_failed") return d.why || "";
    return "";
  }
  function renderEvents() {
    const list = D.events.filter((e) => {
      const kind = (EVENTS[e.type] || [, "admin"])[1];
      return filter === "all" || kind === filter || (filter === "admin" && kind === "admin0");
    });
    $("#events").innerHTML = list.map((e) => {
      const [label, kind] = EVENTS[e.type] || [e.type, "admin"];
      let d = {};
      try { d = JSON.parse(e.detail || "{}"); } catch {}
      const extra = detailText(e.type, d);
      const room = e.room ? ` <span class="room">in <a href="/?r=${encodeURIComponent(e.room)}" target="_blank" rel="noopener">${esc(e.room)}</a></span>` : "";
      return `<li><time datetime="${new Date(e.at).toISOString()}">${esc(clock(e.at))}</time>
        <span class="what"><span class="kind ${kind === "admin0" ? "" : kind}" aria-hidden="true"></span><b>${esc(label)}</b>${extra ? ` · ${esc(extra)}` : ""}${room}</span>
        ${e.n > 1 ? `<span class="n" title="Happened ${e.n} times within a minute">×${e.n}</span>` : "<span></span>"}</li>`;
    }).join("");
    $("#eventsEmpty").hidden = list.length > 0;
  }
  $("#evFilter").addEventListener("click", (e) => {
    const b = e.target.closest("[data-f]");
    if (!b) return;
    filter = b.dataset.f;
    for (const c of $$("#evFilter [data-f]")) c.setAttribute("aria-pressed", String(c === b));
    if (D) renderEvents();
  });

  load();
}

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

  // ---- Rooms ----
  function renderRooms() {
    const rows = D.rooms.map((r) => {
      const live = r.people > 0, closed = !!r.closed;
      const state = closed ? `<span class="state closed">Closed</span>` : live ? `<span class="state live">Live</span>` : "";
      const open = openRoom === r.name;
      return `<tr class="room-row${open ? " open" : ""}" data-room="${esc(r.name)}" aria-expanded="${open}">
        <td class="room"><span class="caret" aria-hidden="true">›</span><a href="/?r=${encodeURIComponent(r.name)}" target="_blank" rel="noopener">${esc(r.name)}</a>${state}</td>
        <td class="num">${live ? r.people : "–"}</td>
        <td class="playing" title="${esc(r.playing)}">${live && r.playing ? esc(r.playing) : "<span class='no'>–</span>"}</td>
        <td class="num">${r.queue || 0}</td>
        <td>${live ? (r.host_here ? `<span class="yes">Here</span>` : `<span class="no">Away</span>`) : "<span class='no'>–</span>"}</td>
        <td class="when">${esc(ago(r.last_active))}</td>
        <td class="acts">
          <button type="button" class="btn" data-act="${closed ? "reopen" : "close"}">${closed ? "Reopen" : "Close"}</button>
          <button type="button" class="btn danger-ghost" data-act="delete">Delete</button>
        </td></tr>${open ? roomDetail(r) : ""}`;
    });
    $("#roomRows").innerHTML = rows.join("");
    $("#roomsEmpty").hidden = D.rooms.length > 0;
  }

  // Delete asks twice (a second tap within 3 s), so a slip can't wipe a room.
  let armed = null, armedT = 0;
  function needsSecondTap(btn, key) {
    if (armed === key && Date.now() - armedT < 3000) { armed = null; return false; }
    armed = key;
    armedT = Date.now();
    const old = btn.textContent;
    btn.classList.add("armed");
    btn.textContent = "Tap again";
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
    // Give the room a moment to report its new state.
    setTimeout(load, 800);
  }
  $("#roomRows").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]");
    if (b) { act(b.closest("tr").dataset.room, b.dataset.act, b); return; }
    if (e.target.closest("a, tr.detail")) return;
    const row = e.target.closest("tr.room-row");
    if (!row) return;
    openRoom = openRoom === row.dataset.room ? null : row.dataset.room;
    renderRooms();
  });

  // ---- Room details (click a room) ----
  let openRoom = null;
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
  function roomDetail(r) {
    const people = r.people > 0 ? json(r.people_json, []) : [];
    const recent = json(r.recent_json, []);
    const ppl = people.length
      ? people.map((p) => `<li><span class="who">${esc(p.name)}${p.host ? `<span class="hosttag">host</span>` : ""}</span>
          <span class="since">joined ${esc(ago(p.since))}</span>
          <span class="meta">${esc(country(p.country))} · ${esc(p.tz || "timezone unknown")} · ${esc(cap(p.device) || "?")}, ${esc(p.browser || "?")}${p.tabs > 1 ? ` · ${p.tabs} tabs` : ""}</span></li>`).join("")
      : `<li class="none">Nobody is in this room right now.</li>`;
    const rec = recent.length
      ? recent.map((h) => `<li title="${esc(h.title)}">${esc(h.title)} <span>· ${esc(h.by || h.channel || "")}</span></li>`).join("")
      : `<li class="none">Nothing played yet.</li>`;
    return `<tr class="detail"><td colspan="7"><div class="detail-grid">
      <div><h3>Here now</h3><ul class="people-list">${ppl}</ul></div>
      <div>
        <div class="room-nums">
          <div><span>First seen</span><b>${esc(ago(r.first_seen))}</b></div>
          <div><span>Most people at once</span><b>${nf.format(r.peak || 0)}</b></div>
          <div><span>Songs played</span><b>${nf.format(r.played || 0)}</b></div>
          <div><span>Chat messages</span><b>${nf.format(r.messages || 0)}</b></div>
        </div>
        <h3>Recently played</h3><ul class="recent-list">${rec}</ul>
      </div>
    </div></td></tr>`;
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
  // Act on any room by name or pasted link (e.g. from a report email).
  $("#byName").addEventListener("submit", (e) => {
    e.preventDefault();
    const b = e.submitter;
    const raw = $("#roomIn").value.trim();
    const name = (raw.match(/[?&]r=([a-z0-9-]{1,40})/) || [])[1] || raw.toLowerCase();
    if (!/^[a-z0-9-]{1,40}$/.test(name)) { toast("That isn't a room name or room link."); return; }
    act(name, b?.dataset.act || "close", b);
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
  $(".filters").addEventListener("click", (e) => {
    const b = e.target.closest("[data-f]");
    if (!b) return;
    filter = b.dataset.f;
    for (const c of $$(".filters [data-f]")) c.setAttribute("aria-pressed", String(c === b));
    if (D) renderEvents();
  });

  load();
}

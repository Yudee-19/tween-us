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
    const t = new Date(D.now);
    $("#updated").textContent = `Updated ${t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}`;

    renderRooms();
    renderCharts();
    renderEvents();
  }

  // ---- Rooms ----
  function renderRooms() {
    const rows = D.rooms.map((r) => {
      const live = r.people > 0, closed = !!r.closed;
      const state = closed ? `<span class="state closed">Closed</span>` : live ? `<span class="state live">Live</span>` : "";
      return `<tr data-room="${esc(r.name)}">
        <td class="room"><a href="/?r=${encodeURIComponent(r.name)}" target="_blank" rel="noopener">${esc(r.name)}</a>${state}</td>
        <td class="num">${live ? r.people : "–"}</td>
        <td class="playing" title="${esc(r.playing)}">${live && r.playing ? esc(r.playing) : "<span class='no'>–</span>"}</td>
        <td class="num">${r.queue || 0}</td>
        <td>${live ? (r.host_here ? `<span class="yes">Here</span>` : `<span class="no">Away</span>`) : "<span class='no'>–</span>"}</td>
        <td class="when">${esc(ago(r.last_active))}</td>
        <td class="acts">
          <button type="button" class="btn" data-act="${closed ? "reopen" : "close"}">${closed ? "Reopen" : "Close"}</button>
          <button type="button" class="btn danger-ghost" data-act="delete">Delete</button>
        </td></tr>`;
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
    if (b) act(b.closest("tr").dataset.room, b.dataset.act, b);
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
    ["songs_added", "Songs added"],
    ["messages", "Chat messages"],
    ["searches", "YouTube searches"],
    ["limited", "Limits hit"],
  ];
  function miniChart(key) {
    const W = 280, H = 96, top = 6, bottom = 16, gap = 6;
    const vals = D.days.map((d) => D.daily[d]?.[key] || 0);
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
      const today = D.daily[D.today]?.[key] || 0;
      return `<div class="mini" data-k="${key}"><div class="mini-head"><span>${label}</span><b>${nf.format(today)}</b></div>${miniChart(key)}</div>`;
    }).join("");
    $("#dayTable").innerHTML =
      `<thead><tr><th>Day</th>${MEASURES.map(([, l]) => `<th class="num">${l}</th>`).join("")}<th class="num">Quota units</th></tr></thead><tbody>` +
      [...D.days].reverse().map((d) => `<tr><td>${dayLong(d)}</td>${MEASURES.map(([k]) => `<td class="num">${nf.format(D.daily[d]?.[k] || 0)}</td>`).join("")}<td class="num">${nf.format(D.daily[d]?.quota_units || 0)}</td></tr>`).join("") +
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
  };
  const LOCKS = { playback: "playback", clear: "clearing", reorder: "queue order" };
  function detailText(type, d) {
    if (type === "host_lock") return `${d.on ? "locked" : "unlocked"} ${LOCKS[d.what] || d.what}`;
    if (type === "person_limited") return d.what ? `on ${d.what}` : "";
    if (type === "ip_limited") return d.what ? `on ${d.what}` : "";
    if (type === "message_deleted") return d.by === "host" ? "by the host" : "by its author";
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

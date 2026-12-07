import { DurableObject } from "cloudflare:workers";

const ROOM_WS = /^\/api\/room\/([a-z0-9-]{1,40})\/ws$/;
const VIDEO_ID = /^[\w-]{11}$/;
const MAX_QUEUE = 500;
const MAX_IMPORT = 200;
const MAX_HISTORY = 20;
// A room and everything in it is deleted after this long without activity (Privacy Policy: 30 days).
// ROOM_IDLE_SECONDS can shorten it for local testing, e.g. `npx wrangler dev --var ROOM_IDLE_SECONDS:20`.
const ROOM_IDLE_DAYS = 30;
const MAX_PEOPLE = 20; // different browsers in one room
const MAX_SOCKETS = 40; // open tabs in one room
// Spotify songs are matched with a YouTube search (100 quota units each); cap it per room per day.
const MAX_MATCHES_PER_DAY = 40;

// How often one person may do each thing in a room: [max, per milliseconds], all must pass.
const ROOM_LIMITS = {
  chat: [[5, 5000], [30, 60000]],
  react: [[10, 5000]],
  add: [[10, 10000], [40, 600000]],
  import: [[3, 600000]],
  playback: [[8, 10000], [30, 60000]], // play, pause, seek, skip, play now
  edit: [[30, 10000], [120, 60000]], // remove, clear, move
  hello: [[10, 60000]], // joining and name changes
  host: [[20, 10000]],
  typing: [[8, 10000]],
  password: [[6, 60000], [20, 600000]], // tries at a room password, per person
  passwordRoom: [[30, 600000]], // tries at a room password, everyone together (stops guessing from many tabs)
};
const KIND = {
  chat: "chat", react: "react", add: "add", import: "import",
  play: "playback", pause: "playback", seek: "playback", skip: "playback", playNow: "playback", ended: "playback",
  remove: "edit", clear: "edit", move: "edit", moveTo: "edit", hello: "hello",
  lock: "host", kick: "host", clearChat: "host", delMsg: "edit", report: "edit",
  makeHost: "host", cohost: "host", setPassword: "host", typing: "typing", roomCursors: "host",
};
const SLOW = {
  chat: "You're sending messages too fast. Wait a few seconds.",
  add: "You're adding songs too fast. Wait a bit.",
  import: "That's a lot of playlists. Wait a few minutes before importing another.",
  playback: "Too many skips and seeks. Wait a few seconds.",
  edit: "Too many queue changes at once. Wait a few seconds.",
  hello: "Too many name changes. Wait a minute.",
  host: "Slow down a little.",
};
// What each host lock covers, and what others are told when they try it.
const LOCKS = {
  playback: "The host has locked playback, so only they can skip, seek or pause.",
  clear: "The host has locked clearing the queue.",
  reorder: "The host has locked the queue order, so only they can move or remove other people's songs.",
};

// Per visitor (IP address) limits on the HTTP routes. Only requests that reach YouTube or
// LRCLIB count; cached answers are free. Searches protect the shared YouTube quota.
const IP_LIMITS = {
  search: [{ k: "s1", max: 6, ms: 60000 }, { k: "sd", max: 40, ms: 86400000 }],
  lookup: [{ k: "l1", max: 20, ms: 60000 }, { k: "ld", max: 300, ms: 86400000 }],
  lyrics: [{ k: "y1", max: 30, ms: 60000 }],
  login: [{ k: "a1", max: 5, ms: 60000 }, { k: "ad", max: 30, ms: 86400000 }],
  // Opening room connections (each tab, each reconnect): stops one visitor flooding rooms.
  ws: [{ k: "w1", max: 30, ms: 60000 }, { k: "wh", max: 300, ms: 3600000 }],
};
// Whole-site caps (one shared counter each), so many visitors together can't use up everything.
// YouTube gives ~100 searches a day: keep ~80 for people's searches and ~15 for matching Spotify
// songs. Raise SEARCH_DAILY_CAP / MATCH_DAILY_CAP (wrangler vars) if Google grants more quota.
const siteCaps = (env) => ({
  search: [{ k: "sd", max: Number(env.SEARCH_DAILY_CAP) || 80, ms: 86400000 }],
  match: [{ k: "md", max: Number(env.MATCH_DAILY_CAP) || 15, ms: 86400000 }],
  // Wrong admin passwords from everywhere together: guessing from many addresses still stops.
  loginFail: [{ k: "lf", max: 40, ms: 3600000 }],
});

// IPv6 users often get a whole block (/64) of addresses; count the block, not each address.
function visitorKey(ip) {
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.split("::");
  const a = head ? head.split(":") : [], b = tail ? tail.split(":") : [];
  const full = [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  return full.slice(0, 4).map((x) => (x || "0").toLowerCase().replace(/^0+(?=.)/, "")).join(":") + "::/64";
}
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

// An error whose message is safe and useful to show to people.
class UserError extends Error {}
class QuotaError extends UserError {}
class LimitError extends UserError {}

async function sha256hex(text) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// A person's public id in rooms: a short hash of their browser's private key.
async function publicId(key) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("sq-id:" + key)));
  return "p-" + [...d.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// One line per notable event, for Cloudflare's Workers Logs (Observability) and `wrangler tail`.
// Never logs IP addresses or chat text. Search the logs for "sq_event".
const log = (event, data = {}) => console.log(JSON.stringify({ sq_event: event, ...data }));

// The one Stats object behind the admin dashboard (/admin). Every room reports to it.
const stats = (env) => env.STATS.get(env.STATS.idFromName("global"));
// Log an event and add it to the admin dashboard's feed. Never throws.
async function report(env, event, data = {}) {
  log(event, data);
  try {
    await stats(env).event(event, data.room || "", data);
  } catch {}
}
// Count YouTube API use, in quota units (search 100, playlist pages 1).
const UNITS = { search: 100, playlists: 1, playlistItems: 1 };

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

// Random, hard-to-guess room names like "tidal-l9xei" (same style the app makes).
const ROOM_WORDS = ["mango", "velvet", "echo", "tidal", "lunar", "pixel", "cobalt", "honey", "static", "orbit"];
function newRoomName() {
  const b = crypto.getRandomValues(new Uint8Array(6));
  const tail = [...b.slice(1)].map((x) => "abcdefghijklmnopqrstuvwxyz0123456789"[x % 36]).join("");
  return ROOM_WORDS[b[0] % ROOM_WORDS.length] + "-" + tail;
}

// Rough device and browser from the user agent (for counts in the admin dashboard only).
const deviceOf = (ua) => (/iPad|Tablet/i.test(ua) ? "tablet" : /Mobi|Android|iPhone/i.test(ua) ? "phone" : "desktop");
const browserOf = (ua) =>
  /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung" :
  /Firefox|FxiOS/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "Other";
const TIMEZONE = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/;

const decode = (s) =>
  String(s ?? "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;

    const ip = req.headers.get("cf-connecting-ip") || "local";
    if (path === "/api/search") return searchRoute(url, env, ip);
    if (path === "/api/lookup") return lookupRoute(url, env, ip);
    if (path === "/api/room-exists") return roomExistsRoute(url, env, ip);
    if (path === "/api/lyrics") return lyricsRoute(url, env, ip);
    if (path.startsWith("/api/admin/")) return adminRoute(req, url, env, ip);

    const m = path.match(ROOM_WS);
    if (m) {
      if (req.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected a WebSocket", { status: 426 });
      }
      try {
        await ipLimit(env, ip, "ws");
      } catch {
        return new Response("Too many connections. Wait a minute.", { status: 429 });
      }
      // Tell the room where the visitor is (country, from Cloudflare) and what they use, for the
      // admin dashboard. Set here so a visitor can't fake them.
      const h = new Headers(req.headers);
      const ua = req.headers.get("user-agent") || "";
      h.set("x-sq-country", String(req.cf?.country || "").slice(0, 2));
      h.set("x-sq-device", deviceOf(ua));
      h.set("x-sq-browser", browserOf(ua));
      return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(new Request(req, { headers: h }));
    }

    if (path.startsWith("/api/")) return json({ error: "not_found" }, 404);

    // Old addresses: pages move to tweenus.yudee.app (the /api routes above keep working there,
    // so rooms already open on the old address stay connected).
    if (isOldHost(url.hostname, env)) return movedPage(url, env);

    // "Join with a code" (homepage form): the code is the room name, or a whole invite link.
    if (path === "/join") {
      const raw = (url.searchParams.get("code") || "").trim();
      const m = raw.match(/[?&]r=([A-Za-z0-9-]{1,40})/);
      const room = (m ? m[1] : raw).toLowerCase();
      let ok = /^[a-z0-9-]{1,40}$/.test(room);
      if (ok) {
        try {
          await ipLimit(env, ip, "lookup");
          ok = await env.ROOMS.get(env.ROOMS.idFromName(room)).exists();
        } catch {}
      }
      return Response.redirect(new URL(ok ? "/?r=" + room : "/?join=notfound#join", url).toString(), 302);
    }
    // "Open a room": make up a room name and go there.
    if (path === "/new") return Response.redirect(new URL("/?r=" + newRoomName() + "&new=1", url).toString(), 302);
    // The homepage lives at "/"; a room link ("/?r=name") still opens the room itself.
    if (path === "/" && !url.searchParams.get("r")) return secure(await env.ASSETS.fetch(new Request(new URL("/home", url), req)), path);
    return secure(await env.ASSETS.fetch(req), path);
  },
};

// ---------- Browser security headers ----------
// Pages may load scripts only from this site and YouTube's player, frames only from YouTube, and
// can't be shown inside other sites. (Inline scripts stay allowed: index.html has a small one.)
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://www.youtube.com https://s.ytimg.com",
  "frame-src https://www.youtube.com https://www.youtube-nocookie.com",
  "img-src 'self' data: https://i.ytimg.com https://*.ytimg.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "connect-src 'self'",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");
function secure(res, path) {
  const r = new Response(res.body, res);
  r.headers.set("x-content-type-options", "nosniff");
  r.headers.set("referrer-policy", "strict-origin-when-cross-origin");
  r.headers.set("x-frame-options", "DENY");
  if ((r.headers.get("content-type") || "").includes("text/html")) r.headers.set("content-security-policy", CSP);
  if (path.startsWith("/admin")) r.headers.set("cache-control", "no-store");
  return r;
}

// ---------- The move from Song Queue (sang.yudee.app) to ’Tween Us (tweenus.yudee.app) ----------
const NEW_ORIGIN = "https://tweenus.yudee.app";
// To try the move locally (wrangler dev rewrites every request's host, so it can't tell addresses
// apart): run a second dev server with --var OLD_HOST_TEST:all --var NEW_ORIGIN_TEST:http://localhost:<port of the first>.
const isOldHost = (host, env) => host === "sang.yudee.app" || host.endsWith(".workers.dev") || env.OLD_HOST_TEST === "all";

// A tiny page instead of a plain redirect: it hands this browser's saved name, browser id and host
// key to the new address in the #fragment (never sent to a server; public/carry.js takes it in), so
// people keep their name and stay host of their rooms. It also has the share tags, for link previews.
function movedPage(url, env) {
  const target = (env.NEW_ORIGIN_TEST || NEW_ORIGIN) + url.pathname + url.search;
  const attr = target.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const js = JSON.stringify(target).replace(/</g, "\\u003c");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>’Tween Us (formerly Song Queue)</title>
<meta name="robots" content="noindex">
<link rel="canonical" href="${attr}">
<meta property="og:site_name" content="’Tween Us">
<meta property="og:title" content="’Tween Us · Same song, same second">
<meta property="og:description" content="Song Queue is now ’Tween Us. Queue YouTube together and hear it at the same moment.">
<meta property="og:image" content="${NEW_ORIGIN}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${NEW_ORIGIN}/og.png">
<link rel="icon" href="${NEW_ORIGIN}/icon.svg" type="image/svg+xml">
<script>
(function () {
  var t = ${js}, d = {}, n = 0;
  try {
    ["sq-name", "sq-cid", "sq-key", "sq-vol", "sq-listen", "sq-chatsound"].forEach(function (k) {
      var v = localStorage.getItem(k);
      if (v !== null) { d[k] = v; n++; }
    });
  } catch (e) {}
  location.replace(t + (n ? "#sqm=" + encodeURIComponent(btoa(unescape(encodeURIComponent(JSON.stringify(d))))) : location.hash));
})();
</script>
<noscript><meta http-equiv="refresh" content="0;url=${attr}"></noscript>
</head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#111013;color:#F4F1FA;font:16px/1.5 system-ui,sans-serif">
<p>Song Queue is now ’Tween Us. <a href="${attr}" style="color:#EDB0C5">Continue to tweenus.yudee.app</a></p>
</body>
</html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

// ---------- Admin (/admin page + /api/admin/*) ----------
// Sign-in: the ADMIN_PASSWORD secret. A correct password gets a cookie signed with it
// (HMAC), good for 30 days; changing the password signs everyone out.
const ADMIN_COOKIE = "sq_admin";
const ADMIN_DAYS = 30;
const enc = new TextEncoder();
async function hmac(secret, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
// Compare without leaking how much matched (both sides hashed to the same length first).
async function sameText(a, b) {
  const [x, y] = await Promise.all([a, b].map(async (v) => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(String(v))))));
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}
async function isAdmin(req, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const c = (req.headers.get("cookie") || "").split(/;\s*/).find((x) => x.startsWith(ADMIN_COOKIE + "="));
  const [exp, sig] = (c?.slice(ADMIN_COOKIE.length + 1) || "").split(".");
  if (!exp || !sig || !(Number(exp) > Date.now())) return false;
  return sameText(sig, await hmac(env.ADMIN_PASSWORD, "sq-admin." + exp));
}
const ROOM_NAME = /^[a-z0-9-]{1,40}$/;

async function adminRoute(req, url, env, ip) {
  if (!env.ADMIN_PASSWORD) return json({ error: "not_set_up" }, 503);
  const secure = url.protocol === "https:" ? "; Secure" : "";
  // Only same-site JSON posts can change anything (on top of the SameSite=Strict cookie).
  if (req.method === "POST" && !(req.headers.get("content-type") || "").includes("application/json")) return json({ error: "bad_request" }, 400);

  if (url.pathname === "/api/admin/login" && req.method === "POST") {
    try {
      await ipLimit(env, ip, "login");
      await siteLimit(env, "loginFail", true);
    } catch (e) {
      return limited(e);
    }
    const { password } = await req.json().catch(() => ({}));
    if (!(await sameText(String(password || ""), env.ADMIN_PASSWORD))) {
      await siteLimit(env, "loginFail").catch(() => {});
      await report(env, "admin_login_failed");
      return json({ error: "wrong_password" }, 401);
    }
    const exp = Date.now() + ADMIN_DAYS * 86400000;
    const res = json({ ok: true });
    res.headers.set("set-cookie", `${ADMIN_COOKIE}=${exp}.${await hmac(env.ADMIN_PASSWORD, "sq-admin." + exp)}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=${ADMIN_DAYS * 86400}${secure}`);
    return res;
  }
  if (url.pathname === "/api/admin/logout" && req.method === "POST") {
    const res = json({ ok: true });
    res.headers.set("set-cookie", `${ADMIN_COOKIE}=; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=0${secure}`);
    return res;
  }

  if (!(await isAdmin(req, env))) return json({ error: "signed_out" }, 401);
  if (url.pathname === "/api/admin/stats" && req.method === "GET") {
    const res = json(await stats(env).dashboard());
    res.headers.set("cache-control", "no-store");
    return res;
  }
  if (url.pathname === "/api/admin/joins" && req.method === "GET") {
    const res = json({ joins: await stats(env).joinLog(url.searchParams.get("q") || "", Number(url.searchParams.get("limit")) || 200) });
    res.headers.set("cache-control", "no-store");
    return res;
  }
  if (url.pathname === "/api/admin/room" && req.method === "POST") {
    const { name, action } = await req.json().catch(() => ({}));
    if (!ROOM_NAME.test(name || "")) return json({ error: "bad_room" }, 400);
    const room = env.ROOMS.get(env.ROOMS.idFromName(name));
    if (action === "close" || action === "reopen") return json(await room.adminClose(action === "close"));
    if (action === "delete") return json(await room.adminDelete());
    return json({ error: "bad_action" }, 400);
  }
  return json({ error: "not_found" }, 404);
}

// ---------- YouTube ----------

async function ytApi(env, endpoint, params) {
  if (!env.YOUTUBE_API_KEY) throw new UserError("YouTube search isn't set up on this site (no API key).");
  const api = new URL("https://www.googleapis.com/youtube/v3/" + endpoint);
  api.search = new URLSearchParams({ ...params, key: env.YOUTUBE_API_KEY });
  const r = await fetch(api);
  try {
    await stats(env).count({ quota_units: UNITS[endpoint] || 1, ...(endpoint === "search" ? { searches: 1 } : {}) });
  } catch {}
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const reason = body?.error?.errors?.[0]?.reason || "";
    if (/quota/i.test(reason)) await report(env, "youtube_quota_used_up", { endpoint });
    if (/quota/i.test(reason)) throw new QuotaError("Today's YouTube search limit is used up. It resets at midnight Pacific time.");
    if (endpoint === "playlistItems" && (reason === "playlistNotFound" || reason === "invalid" || r.status === 404)) throw new UserError("YouTube couldn't find that playlist. Is it public or unlisted?");
    throw new UserError("YouTube returned an error. Try again in a moment.");
  }
  return body;
}

// mode "videos": YouTube's normal ranking (music videos, lyric videos, live, covers).
// mode "songs": the official album-art uploads from YouTube Music's auto-made "Artist - Topic"
// channels. Every one of those has "Provided to YouTube by …" in its description, so adding
// that phrase to the query brings them to the top (about 9 in 10 results). Same quota cost.
// beforeApi runs only when the answer isn't cached (it may throw to stop the search).
async function ytSearch(env, q, max = 10, mode = "videos", beforeApi) {
  const songs = mode === "songs";
  const cache = caches.default;
  const cacheKey = new Request(
    `https://song-queue.cache/search?m=${songs ? "s" : "v"}&n=${max}&q=` + encodeURIComponent(q.toLowerCase())
  );
  const hit = await cache.match(cacheKey);
  if (hit) return hit.json();

  if (beforeApi) await beforeApi();
  const params = {
    part: "snippet", type: "video", videoEmbeddable: "true", maxResults: String(max),
    q: songs ? `${q} "provided to youtube by"` : q,
  };
  const data = await ytApi(env, "search", params);
  let items = (data.items || [])
    .filter((it) => VIDEO_ID.test(it?.id?.videoId || ""))
    .map((it) => {
      const channel = decode(it.snippet?.channelTitle);
      const song = / - Topic$/.test(channel);
      return { id: it.id.videoId, title: decode(it.snippet?.title), channel: channel.replace(/ - Topic$/, ""), song };
    });
  // Official songs first, keeping YouTube's order within each group.
  if (songs) items = [...items.filter((i) => i.song), ...items.filter((i) => !i.song)];

  // The Cache API only stores on a custom domain; on workers.dev this is a no-op.
  await cache.put(
    cacheKey,
    new Response(JSON.stringify(items), { headers: { "cache-control": "public, max-age=21600" } })
  );
  return items;
}

// Playlist items cost 1 quota unit per 50 songs.
async function ytPlaylist(env, listId) {
  const [meta, items] = await Promise.all([
    ytApi(env, "playlists", { part: "snippet", id: listId }).catch(() => null),
    (async () => {
      const out = [];
      let pageToken = "", pages = 0;
      do {
        const params = { part: "snippet", playlistId: listId, maxResults: "50" };
        if (pageToken) params.pageToken = pageToken;
        const d = await ytApi(env, "playlistItems", params);
        for (const it of d.items || []) {
          const sn = it.snippet || {};
          const id = sn.resourceId?.videoId;
          // Deleted and private videos have no owner channel.
          if (!VIDEO_ID.test(id || "") || !sn.videoOwnerChannelTitle) continue;
          out.push({
            id,
            title: decode(sn.title),
            channel: decode(sn.videoOwnerChannelTitle).replace(/ - Topic$/, ""),
          });
        }
        pageToken = d.nextPageToken || "";
        pages++;
      } while (pageToken && out.length < MAX_IMPORT && pages < 10); // at most 10 pages (500 entries)
      return out;
    })(),
  ]);
  return { name: decode(meta?.items?.[0]?.snippet?.title) || "a YouTube playlist", items };
}

// ---------- Spotify (reads the public embed page; no account or key needed) ----------

async function spotifyList(kind, id) {
  const r = await fetch(`https://open.spotify.com/embed/${kind}/${id}`, {
    headers: { "user-agent": BROWSER_UA, "accept-language": "en" },
  });
  if (!r.ok) throw new UserError(`Spotify couldn't find that ${kind}. Is it public?`);
  const html = await r.text();
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  let entity;
  try {
    entity = JSON.parse(m[1])?.props?.pageProps?.state?.data?.entity;
  } catch {
    throw new UserError("Couldn't read that Spotify link. Spotify may have changed their page.");
  }
  const list = (entity?.trackList || []).filter((t) => t?.title);
  if (!list.length) throw new UserError(`That Spotify ${kind} looks empty or private.`);
  return {
    name: String(entity.name || `a Spotify ${kind}`),
    items: list.slice(0, MAX_IMPORT).map((t) => ({
      title: String(t.title).slice(0, 200),
      channel: String(t.subtitle || "").replace(/ /g, " ").slice(0, 100),
    })),
  };
}

async function loadPlaylist(env, url) {
  const sp = url.match(/(?:open\.spotify\.com\/(?:intl-[\w-]+\/)?|spotify:)(playlist|album)[/:]([A-Za-z0-9]{22})/);
  if (sp) return { source: "spotify", ...(await spotifyList(sp[1], sp[2])) };
  const yt = url.match(/[?&]list=([\w-]{10,64})/);
  if (yt) {
    if (/^RD/.test(yt[1])) {
      throw new UserError("YouTube mixes and radio stations can't be imported. Save the songs to a playlist first.");
    }
    return { source: "youtube", ...(await ytPlaylist(env, yt[1])) };
  }
  throw new UserError("That doesn't look like a YouTube, YouTube Music or Spotify playlist link.");
}

// ---------- HTTP routes ----------

// Count one request from this visitor; throws LimitError when over a limit.
async function ipLimit(env, ip, what) {
  const r = await env.LIMITS.get(env.LIMITS.idFromName(visitorKey(ip))).hit(IP_LIMITS[what]);
  if (!r.ok) {
    await report(env, "ip_limited", { what, retry: r.retry });
    const e = new LimitError("rate_limited");
    e.retry = r.retry;
    throw e;
  }
}
const limited = (e) => json({ error: e.site ? "site_limit" : "rate_limited", retry: e.retry }, 429);

// A whole-site counter (see siteCaps). check=true only looks; otherwise it counts one.
async function siteLimit(env, what, check = false) {
  const stub = env.LIMITS.get(env.LIMITS.idFromName("site:" + what));
  const r = await (check ? stub.peek(siteCaps(env)[what]) : stub.hit(siteCaps(env)[what]));
  if (!r.ok) {
    const e = new LimitError("site_limit");
    e.retry = r.retry;
    e.site = true;
    throw e;
  }
}

async function searchRoute(url, env, ip) {
  const q = (url.searchParams.get("q") || "").trim().slice(0, 100);
  if (!q) return json({ items: [] });
  if (!env.YOUTUBE_API_KEY) return json({ error: "no_key" }, 501);
  const mode = url.searchParams.get("type") === "videos" ? "videos" : "songs";
  try {
    const before = async () => {
      await ipLimit(env, ip, "search");
      await siteLimit(env, "search");
    };
    return json({ items: await ytSearch(env, q, 10, mode, before), type: mode });
  } catch (e) {
    if (e instanceof LimitError) return limited(e);
    try {
      await stats(env).count({ search_failed: 1 });
    } catch {}
    return json({ error: e instanceof QuotaError ? "quotaExceeded" : "youtube_error" }, 502);
  }
}

// "Join with a code": is there a room by that name? (Rate limited like link lookups, so codes
// can't be guessed by trying lots of them.)
async function roomExistsRoute(url, env, ip) {
  const raw = (url.searchParams.get("code") || "").trim();
  const m = raw.match(/[?&]r=([A-Za-z0-9-]{1,40})/);
  const room = (m ? m[1] : raw).toLowerCase();
  if (!/^[a-z0-9-]{1,40}$/.test(room)) return json({ room: null, exists: false });
  try {
    await ipLimit(env, ip, "lookup");
  } catch (e) {
    return limited(e);
  }
  return json({ room, exists: await env.ROOMS.get(env.ROOMS.idFromName(room)).exists() });
}

// Title lookup for a pasted link via YouTube oEmbed (no API key needed).
async function lookupRoute(url, env, ip) {
  const id = url.searchParams.get("id") || "";
  if (!VIDEO_ID.test(id)) return json({ error: "bad_id" }, 400);
  try {
    await ipLimit(env, ip, "lookup");
  } catch (e) {
    return limited(e);
  }
  const r = await fetch(
    "https://www.youtube.com/oembed?format=json&url=" +
      encodeURIComponent("https://www.youtube.com/watch?v=" + id)
  );
  if (!r.ok) return json({ error: "not_found" }, 404);
  const d = await r.json();
  return json({ id, title: String(d.title || "Untitled"), channel: String(d.author_name || "") });
}

// Lyrics from LRCLIB (free, no key). YouTube titles are messy
// ("Artist - Song (Official Video) | Movie"), so try a few cleaned-up queries
// and score the results by artist, title and song length.
async function lyricsRoute(url, env, ip) {
  const title = (url.searchParams.get("title") || "").slice(0, 200);
  const artist = (url.searchParams.get("artist") || "").slice(0, 100);
  const dur = Math.round(Number(url.searchParams.get("dur")) || 0);
  if (!title) return json({ error: "no_title" }, 400);

  const cache = caches.default;
  const cacheKey = new Request(
    "https://song-queue.cache/lyrics?" + new URLSearchParams({ t: title.toLowerCase(), a: artist.toLowerCase(), d: String(dur) })
  );
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  try {
    await ipLimit(env, ip, "lyrics");
  } catch (e) {
    return limited(e);
  }

  const base = title
    .split("|")[0]
    .replace(/[([][^)\]]*[)\]]/g, " ")
    .replace(/\b(official|lyrics?|video|audio|4k|hd|remaster(ed)?|visuali[sz]er|full song)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const art = artist.split(",")[0].replace(/ - Topic$/i, "").replace(/vevo$/i, "").trim();
  // "Artist ft Guest - Song ft Guest": drop the "ft …" guest from each side of the dash,
  // not from the whole title (which would throw away the song name).
  const parts = base
    .split(/\s[-–—]\s/)
    .map((s) => s.replace(/\s\b(ft|feat|featuring)\b\.?\s.*$/i, "").trim())
    .filter(Boolean);
  const queries = [
    ...new Set(parts.length > 1 ? [parts.join(" "), parts[1] + " " + art, parts[1], parts[0]] : [`${parts[0] || base} ${art}`, parts[0] || base]),
  ].filter((q) => q.trim().length > 1).slice(0, 3);

  const hay = (title + " " + artist).toLowerCase();
  let best = null, bestScore = -Infinity, answered = false;
  for (const q of queries) {
    const r = await fetch("https://lrclib.net/api/search?q=" + encodeURIComponent(q), {
      headers: { "user-agent": "song-queue/1.0" },
      signal: AbortSignal.timeout(8000),
    }).catch(() => null);
    if (!r?.ok) continue;
    answered = true;
    const list = await r.json().catch(() => []);
    for (const x of (Array.isArray(list) ? list : []).slice(0, 20)) {
      if (!x.syncedLyrics && !x.plainLyrics) continue;
      let sc = x.syncedLyrics ? 2 : 0;
      if (dur && x.duration) {
        const d = Math.abs(x.duration - dur);
        sc += d < 3 ? 5 : d < 8 ? 3 : d < 20 ? 1 : -3;
      }
      const a = String(x.artistName || "").toLowerCase().split(/[,&]/)[0].trim();
      if (a && hay.includes(a)) sc += 4;
      const t = String(x.trackName || "").toLowerCase().slice(0, 24);
      if (t && hay.includes(t)) sc += 3;
      if (sc > bestScore) { best = x; bestScore = sc; }
    }
    if (bestScore >= 11) break;
  }

  // LRCLIB didn't answer at all: say so (and don't cache), so the page can retry.
  const lyricsCount = (k) => stats(env).count({ [k]: 1 }).catch(() => {});
  if (!answered) {
    await lyricsCount("lyrics_down");
    return json({ error: "unavailable" }, 503);
  }
  await lyricsCount(best && bestScore >= 5 ? "lyrics_found" : "lyrics_missing");

  const res =
    best && bestScore >= 5
      ? json({
          track: String(best.trackName || ""),
          artist: String(best.artistName || ""),
          synced: best.syncedLyrics || null,
          plain: best.plainLyrics || null,
        })
      : json({ error: "not_found" }, 404);
  res.headers.set("cache-control", "public, max-age=86400");
  await cache.put(cacheKey, res.clone());
  return res;
}

const REACTIONS = new Set(["🔥", "❤️", "😂", "👏", "😍", "🕺"]);
// Parts of the page a live cursor can be over (must match CURSOR_ZONES in public/app.js).
const CURSOR_ZONES = new Set(["top", "screen", "np", "lyrics", "queue", "chat", "dock", "page"]);

// ---------- Room ----------

// One Durable Object per room: holds the queue, the playback clock and the chat,
// and pushes the full state to every connected browser on each change.
// Spotify songs are queued by name and matched to a YouTube video only when they
// are next up, so a big playlist doesn't use up the daily search quota.
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.state = { queue: [], current: null, playing: false, startedAt: 0, pausedPos: 0, history: [] };
    this.chat = [];
    this.host = null; // { cid, key }: whoever opened the room; key is a secret only their browser has
    this.bans = []; // browser ids the host removed
    this.cohosts = []; // ids of people the host made co-hosts
    this.pw = null; // { salt, hash } when the host set a room password
    this.pwOk = []; // ids of people who got in with the password (not asked again)
    this.resolving = new Set();
    this.importing = false;
    this.curAt = new WeakMap(); // socket -> when it last sent a cursor position (rate limit)
    this.leaving = new Map(); // cid -> timer for a "left" note that waits in case it was just a refresh
    this.touched = 0; // when the clean-up alarm was last pushed back
    this.hits = new Map(); // person (cid or socket) -> { kind: [times] } for ROOM_LIMITS
    this.slowTold = new WeakMap(); // socket -> when we last said "slow down"
    this.pending = {}; // counts not yet sent to Stats
    this.pendingSongs = [];
    this.reportT = null;
    this.closed = false; // closed by the site admin
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get("state");
      if (saved) this.state = saved;
      this.chat = (await ctx.storage.get("chat")) || [];
      this.host = (await ctx.storage.get("host")) || null;
      this.bans = (await ctx.storage.get("bans")) || [];
      this.cohosts = (await ctx.storage.get("cohosts")) || [];
      this.pw = (await ctx.storage.get("pw")) || null;
      this.pwOk = (await ctx.storage.get("pwOk")) || [];
      this.name = (await ctx.storage.get("name")) || "";
      this.closed = (await ctx.storage.get("closed")) || false;
      // Only rooms someone has joined show in the admin dashboard (not every link opened).
      this.hasData = !!(saved || this.chat.length || this.host || this.closed);
      // Rooms made before clean-up existed have no alarm yet: give them one.
      if ((saved || this.chat.length) && !(await ctx.storage.getAlarm())) await this.touch(true);
    });
  }

  idleMs() {
    return (Number(this.env.ROOM_IDLE_SECONDS) || ROOM_IDLE_DAYS * 86400) * 1000;
  }

  // Something happened in the room: push the clean-up back to 30 days from now.
  // Only every few hours (so busy rooms don't write the alarm on every message), and the
  // alarm gets that much extra, so a room is never deleted sooner than 30 days.
  async touch(force) {
    const now = Date.now();
    const every = Math.min(6 * 3600 * 1000, this.idleMs() / 10);
    if (!force && now - this.touched < every) return;
    this.touched = now;
    await this.ctx.storage.setAlarm(now + this.idleMs() + every);
    if (this.name) await this.ctx.storage.put("name", this.name); // stored only alongside real room data
  }

  // 30 days without activity: delete the room (queue, history, chat, cached song matches).
  async alarm() {
    if (this.ctx.getWebSockets().length) {
      // Someone still has the room open: it's in use, so check again later.
      this.touched = 0;
      return this.touch(true);
    }
    await this.event("room_deleted", { reason: "30 days without activity" });
    this.forget();
    try {
      await stats(this.env).roomGone(this.name);
    } catch {}
    await this.ctx.storage.deleteAll();
    this.state = { queue: [], current: null, playing: false, startedAt: 0, pausedPos: 0, history: [] };
    this.chat = [];
    this.host = null;
    this.bans = [];
    this.cohosts = [];
    this.pw = null;
    this.pwOk = [];
    this.touched = 0;
  }

  async fetch(req) {
    // Remember the room's name, only so the logs can say which room something happened in.
    this.name ||= new URL(req.url).pathname.match(ROOM_WS)?.[1] || "?";
    const { 0: client, 1: server } = new WebSocketPair();
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) {
      server.accept();
      this.full(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      name: "Guest",
      country: req.headers.get("x-sq-country") || "",
      device: req.headers.get("x-sq-device") || "",
      browser: req.headers.get("x-sq-browser") || "",
    });
    // Send the room right away, so the join screen can show what's playing.
    // A room with a password shows nothing (not even what's playing) until the password is given.
    // (People let in before aren't asked again: their join decides, so only say there is one.)
    if (this.pw) server.send(JSON.stringify({ t: "pwRoom" }));
    else server.send(JSON.stringify({ t: "state", ...this.roles(), s: this.state, peers: this.peerList(), now: Date.now() }));
    return new Response(null, { status: 101, webSocket: client });
  }

  full(ws) {
    this.event("room_full");
    try {
      ws.send(JSON.stringify({ t: "full", max: MAX_PEOPLE }));
      ws.close(4001, "room full");
    } catch {}
  }

  // Sliding-window rate limit for one person and one kind of action (see ROOM_LIMITS).
  allow(who, kind) {
    const rules = ROOM_LIMITS[kind];
    if (!rules) return true;
    const now = Date.now();
    const longest = Math.max(...rules.map((r) => r[1]));
    const mine = this.hits.get(who) || {};
    const times = (mine[kind] || []).filter((t) => t > now - longest);
    for (const [max, ms] of rules) {
      if (times.filter((t) => t > now - ms).length >= max) return false;
    }
    times.push(now);
    mine[kind] = times;
    this.hits.set(who, mine);
    return true;
  }

  slow(ws, kind) {
    if (!SLOW[kind]) return; // reactions are just dropped
    const now = Date.now();
    if (now - (this.slowTold.get(ws) || 0) < 3000) return;
    this.slowTold.set(ws, now);
    this.event("person_limited", { what: kind });
    this.notice(ws, SLOW[kind]);
  }

  async checkPassword(given) {
    if (!this.pw) return true;
    const h = await sha256hex(this.pw.salt + ":" + given.trim());
    let d = h.length ^ this.pw.hash.length;
    for (let i = 0; i < h.length; i++) d |= h.charCodeAt(i) ^ this.pw.hash.charCodeAt(i);
    return d === 0;
  }

  // host, co-hosts and whether there's a password: sent with every state update.
  roles() {
    return { host: this.host?.cid || null, cohosts: this.cohosts, pw: !!this.pw };
  }

  sendAll(obj, except) {
    const msg = JSON.stringify(obj);
    for (const w of this.ctx.getWebSockets()) {
      if (w === except) continue;
      if (this.pw && !w.deserializeAttachment()?.joined) continue; // still at the password screen
      try {
        w.send(msg);
      } catch {}
    }
  }

  note(text) {
    this.sendAll({ t: "chat", m: { sys: true, text, at: Date.now() } });
  }

  async save() {
    await this.ctx.storage.put("state", this.state);
    await this.touch();
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > 4000) return;
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    const s = this.state;
    const now = Date.now();
    const att = ws.deserializeAttachment() || {};
    const who = att.name || "Guest";
    const kind = KIND[m.t];
    if (kind && !this.allow(att.cid || ws, kind)) return this.slow(ws, kind);
    if (m.t !== "hello" && !att.joined) return;
    const owner = !!att.host;
    const host = owner || (!!att.cid && this.cohosts.includes(att.cid)); // host or co-host
    const locks = s.locks || {};
    // Host locks: others are told, nothing changes.
    const locked = (what) => {
      if (host || !locks[what]) return false;
      this.notice(ws, LOCKS[what]);
      return true;
    };

    switch (m.t) {
      case "hello": {
        const name = String(m.name || "").trim().slice(0, 24) || "Guest";
        // Who this is: an id made from the browser's private key (sent only to the server), so a
        // refresh or a second tab is the same person, and nobody can copy someone else's id.
        // Fixed once joined: changing it later would dodge limits and bans.
        const key = /^[\w-]{16,64}$/.test(m.key || "") ? m.key : "";
        const cid = att.joined ? att.cid : key ? await publicId(key) : "g-" + crypto.randomUUID();
        if (this.bans.includes(cid)) return this.kickSocket(ws);
        if (this.closed) return this.shut(ws, "closed");
        this.gone = false;
        if (!att.joined) {
          const here = new Set(this.peerList().map((p) => p.cid));
          if (!here.has(cid) && here.size >= MAX_PEOPLE) return this.full(ws);
        }
        // The first person to join a room becomes its host. Their browser proves it with the same
        // private key (never sent to anyone else).
        // The host is known by id (made from the private key, so it can't be copied); rooms from
        // before that are matched by key once and switched over.
        let isHost = att.joined ? !!att.host : !!key && (this.host?.cid === cid || this.host?.key === key);
        if (isHost && this.host.cid !== cid) {
          this.host = { cid };
          await this.ctx.storage.put("host", this.host);
        }
        // Room password: asked of new people only. The host, co-hosts, people already let in, and
        // anyone in the room when it was set get straight in.
        if (!att.joined && this.pw && !isHost && !this.cohosts.includes(cid) && !this.pwOk.includes(cid)) {
          const given = typeof m.pw === "string" ? m.pw.slice(0, 100) : "";
          if (!given) {
            ws.send(JSON.stringify({ t: "needPassword", wrong: false }));
            return;
          }
          // Count every try BEFORE checking it, per person and for the whole room, so guessing stops
          // at the limit (a right guess past the limit is refused too, until the wait is over).
          if (!this.allow("pw:" + cid, "password") || !this.allow("pw:room", "passwordRoom")) {
            ws.send(JSON.stringify({ t: "needPassword", wrong: false, wait: true }));
            return;
          }
          if (!(await this.checkPassword(given))) {
            ws.send(JSON.stringify({ t: "needPassword", wrong: true }));
            return;
          }
          this.pwOk = [...this.pwOk.filter((x) => x !== cid), cid].slice(-500);
          await this.ctx.storage.put("pwOk", this.pwOk);
        }
        if (!this.host && key) {
          this.host = { cid };
          await this.ctx.storage.put("host", this.host);
          isHost = true;
          await this.event("room_opened");
          this.bump("rooms_opened");
        }
        const tz = typeof m.tz === "string" && m.tz.length <= 50 && TIMEZONE.test(m.tz) ? m.tz : att.tz || "";
        // Was anyone else in the room? (Checked before this socket counts as joined.)
        const wasEmpty = !att.joined && !this.ctx.getWebSockets().some((w) => w !== ws && w.deserializeAttachment()?.joined);
        ws.serializeAttachment({ ...att, name, cid, joined: true, host: isHost, tz, joinedAt: att.joinedAt || now });
        this.hasData = true;
        await this.touch();
        if (wasEmpty) await this.wakeUp(now);
        if (!att.joined) {
          ws.send(JSON.stringify({ t: "you", cid }));
          ws.send(JSON.stringify({ t: "chatlog", msgs: this.chat }));
          const back = this.leaving.has(cid);
          if (back) {
            clearTimeout(this.leaving.get(cid));
            this.leaving.delete(cid);
          }
          const elsewhere = this.ctx.getWebSockets().some((w) => w !== ws && w.deserializeAttachment()?.cid === cid);
          if (!back && !elsewhere) {
            this.note(`${name} joined`);
            this.bump("joins");
            // 30-day join log for the admin (Privacy Policy: "Join log").
            const a = ws.deserializeAttachment() || {};
            try {
              await stats(this.env).join({ room: this.name, name, country: a.country, tz: a.tz, device: a.device, browser: a.browser, host: isHost });
            } catch {}
          }
        } else if (att.name && att.name !== name) {
          this.note(`${att.name} is now ${name}`);
        }
        this.broadcast();
        this.reportSoon();
        return;
      }
      case "chat": {
        const text = String(m.text || "").trim().slice(0, 500);
        if (!text) return;
        const msg = { id: crypto.randomUUID(), name: who, cid: att.cid, text, at: now };
        // A reply carries a short quote of the original, so it still makes sense if that one is deleted.
        const orig = typeof m.replyTo === "string" ? this.chat.find((x) => x.id === m.replyTo && !x.sys) : null;
        if (orig) msg.reply = { id: orig.id, name: orig.name, text: String(orig.text).slice(0, 120) };
        this.chat = [...this.chat, msg].slice(-100);
        await this.ctx.storage.put("chat", this.chat);
        await this.touch();
        this.bump("messages");
        this.sendAll({ t: "chat", m: msg });
        return;
      }
      case "cur": {
        // Live cursors: relayed to everyone else, never saved. Position is a fraction (0–1)
        // of one part of the page ("zone"), so it lands on the same thing on every screen.
        if (s.cursorsOff && !m.off) return; // the host turned cursors off for the room
        if (!m.off) {
          // At most ~12 a second per tab (the browser sends no more than that; this stops a
          // modified page from flooding the room). "off" always goes through, so a cursor never sticks.
          if (now - (this.curAt.get(ws) || 0) < 70) return;
          this.curAt.set(ws, now);
        }
        const msg = { t: "cur", cid: att.cid, name: who };
        if (m.off) msg.off = true;
        else {
          if (!CURSOR_ZONES.has(m.z)) return;
          const x = Number(m.x), y = Number(m.y);
          if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return;
          Object.assign(msg, { z: m.z, x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 });
        }
        this.sendAll(msg, ws);
        return;
      }
      case "react": {
        // Not saved: reactions only matter to whoever is here right now.
        if (!REACTIONS.has(m.e)) return;
        this.sendAll({ t: "react", e: m.e, name: who, cid: att.cid });
        return;
      }
      case "import":
        await this.importPlaylist(ws, who, String(m.url || "").slice(0, 500));
        return;
      case "add": {
        const it = m.item || {};
        if (!VIDEO_ID.test(it.id || "")) return;
        if (s.queue.length >= MAX_QUEUE) return this.tell(ws, "The queue is full (500 songs).");
        s.queue.push({
          key: crypto.randomUUID(),
          id: it.id,
          title: String(it.title || "Untitled").slice(0, 200),
          channel: String(it.channel || "").slice(0, 100),
          by: who,
          bycid: att.cid,
        });
        this.bump("songs_added");
        this.bump("src_" + (["search", "link", "again"].includes(m.src) ? m.src : "link"));
        this.song("adds", s.queue[s.queue.length - 1]);
        if (!s.current) this.advance(now);
        break;
      }
      case "remove": {
        const it = s.queue.find((q) => q.key === m.key);
        if (!it) return;
        if (it.bycid !== att.cid && locked("reorder")) return;
        s.queue = s.queue.filter((q) => q !== it);
        break;
      }
      case "clear":
        if (!s.queue.length || locked("clear")) return;
        s.queue = [];
        this.note(`${who} cleared the queue`);
        break;
      case "move": {
        if (locked("reorder")) return;
        const i = s.queue.findIndex((q) => q.key === m.key);
        const j = i + (m.dir < 0 ? -1 : 1);
        if (i < 0 || j < 0 || j >= s.queue.length) return;
        [s.queue[i], s.queue[j]] = [s.queue[j], s.queue[i]];
        break;
      }
      case "moveTo": {
        // Drag and drop: put a song at a new position in the queue.
        if (locked("reorder")) return;
        const i = s.queue.findIndex((q) => q.key === m.key);
        if (i < 0) return;
        const j = Math.max(0, Math.min(s.queue.length - 1, Math.floor(Number(m.to) || 0)));
        if (i === j) return;
        const [it] = s.queue.splice(i, 1);
        s.queue.splice(j, 0, it);
        break;
      }
      case "playNow": {
        if (locked("playback")) return;
        const i = s.queue.findIndex((q) => q.key === m.key);
        if (i < 0) return;
        const [it] = s.queue.splice(i, 1);
        s.queue.unshift(it);
        this.advance(now);
        break;
      }
      case "play":
        if (!s.current?.id || s.playing || locked("playback")) return;
        s.startedAt = now - s.pausedPos * 1000;
        s.playing = true;
        s.autoPaused = false;
        break;
      case "pause":
        if (!s.playing || locked("playback")) return;
        s.pausedPos = (now - s.startedAt) / 1000;
        s.playing = false;
        s.autoPaused = false;
        break;
      case "seek": {
        if (!s.current?.id || locked("playback")) return;
        const pos = Math.min(86400, Math.max(0, Number(m.pos) || 0)); // a number, at most a day
        if (s.playing) s.startedAt = now - pos * 1000;
        else s.pausedPos = pos;
        break;
      }
      case "skip":
        if (!s.current || m.key !== s.current.key || locked("playback")) return;
        this.advance(now);
        break;
      case "ended": {
        // Keyed so two browsers reporting the same end only advance once.
        if (!s.current || m.key !== s.current.key) return;
        // Playback locked: someone else's "ended" counts only once the song has played a while,
        // or for a video that can't play while the host isn't here to report it themselves.
        if (!host && locks.playback) {
          const played = (s.playing ? now - s.startedAt : s.pausedPos * 1000) / 1000;
          const hostHere = this.ctx.getWebSockets().some((w) => w.deserializeAttachment()?.host);
          if (played < 20 && !(m.err && !hostHere)) return;
        }
        if (m.err) {
          this.bump("unplayable");
          this.song("fails", s.current);
        }
        this.advance(now);
        break;
      }
      case "report": {
        // Someone opened a Report email (the email itself goes straight to the Grievance Officer).
        const kind = m.kind === "message" ? "message" : "room";
        this.bump("report_" + kind);
        await this.event("report_clicked", { kind });
        return;
      }
      // ---- Host only ----
      case "roomCursors": {
        // Host or co-host turns live cursors off (or back on) for everybody in the room.
        if (!host) return;
        const off = !m.on;
        if (!!s.cursorsOff === off) return;
        s.cursorsOff = off;
        await this.event("room_cursors", { on: !off });
        this.note(`${who} turned live cursors ${off ? "off" : "on"} for the room`);
        if (off) this.sendAll({ t: "curClear" }); // everyone drops the cursors on screen now
        break;
      }
      case "lock": {
        if (!host || !(m.what in LOCKS)) return;
        s.locks = { ...locks, [m.what]: !!m.on };
        await this.event("host_lock", { what: m.what, on: !!m.on });
        this.note(`${who} ${m.on ? "locked" : "unlocked"} ${m.what === "playback" ? "playback" : m.what === "clear" ? "clearing the queue" : "the queue order"}`);
        break;
      }
      case "makeHost": {
        // Hand the room over. The old host becomes a co-host.
        if (!owner || typeof m.cid !== "string" || m.cid === att.cid) return;
        const target = this.ctx.getWebSockets().filter((w) => w.deserializeAttachment()?.joined && w.deserializeAttachment()?.cid === m.cid);
        const name = target[0]?.deserializeAttachment()?.name;
        if (!name) return;
        this.host = { cid: m.cid };
        this.cohosts = [...this.cohosts.filter((x) => x !== m.cid && x !== att.cid), att.cid].slice(-10);
        await this.ctx.storage.put("host", this.host);
        await this.ctx.storage.put("cohosts", this.cohosts);
        for (const w of this.ctx.getWebSockets()) {
          const a = w.deserializeAttachment() || {};
          if (a.cid === m.cid || a.cid === att.cid) w.serializeAttachment({ ...a, host: a.cid === m.cid });
        }
        await this.event("host_handed_over");
        this.note(`${who} made ${name} the host`);
        this.broadcast();
        return;
      }
      case "cohost": {
        if (!owner || typeof m.cid !== "string" || m.cid === att.cid) return;
        const target = this.ctx.getWebSockets().find((w) => w.deserializeAttachment()?.joined && w.deserializeAttachment()?.cid === m.cid);
        const name = target?.deserializeAttachment()?.name;
        if (!name && m.on) return; // can only add someone who's here (removing works any time)
        const was = this.cohosts.includes(m.cid);
        if (!!m.on === was) return;
        if (m.on && this.cohosts.length >= 10) return this.notice(ws, "A room can have up to 10 co-hosts.");
        this.cohosts = m.on ? [...this.cohosts, m.cid] : this.cohosts.filter((x) => x !== m.cid);
        await this.ctx.storage.put("cohosts", this.cohosts);
        await this.event(m.on ? "cohost_added" : "cohost_removed");
        this.note(m.on ? `${who} made ${name} a co-host` : `${who} removed ${name || "someone"} as co-host`);
        this.broadcast();
        return;
      }
      case "setPassword": {
        if (!owner) return;
        const pw = typeof m.password === "string" ? m.password.trim().slice(0, 100) : "";
        if (pw && pw.length < 3) return this.notice(ws, "Use at least 3 characters for the room password.");
        if (pw) {
          const salt = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
          this.pw = { salt, hash: await sha256hex(salt + ":" + pw) };
          // Everyone here now stays in; only new people are asked.
          this.pwOk = [...new Set(this.peerList().map((p) => p.cid))];
          await this.ctx.storage.put("pw", this.pw);
          await this.ctx.storage.put("pwOk", this.pwOk);
        } else {
          this.pw = null;
          this.pwOk = [];
          await this.ctx.storage.delete("pw");
          await this.ctx.storage.delete("pwOk");
        }
        await this.event(pw ? "room_password_set" : "room_password_removed");
        this.note(pw ? `${who} set a room password` : `${who} removed the room password`);
        this.broadcast();
        return;
      }
      case "typing": {
        // "Asha is typing…": passed on, never saved.
        this.sendAll({ t: "typing", cid: att.cid, name: who }, ws);
        return;
      }
      case "kick": {
        if (!host || typeof m.cid !== "string" || m.cid === att.cid) return;
        // Co-hosts can't remove the host or other co-hosts.
        if (!owner && (m.cid === this.host?.cid || this.cohosts.includes(m.cid))) return;
        const target = this.ctx.getWebSockets().filter((w) => w.deserializeAttachment()?.cid === m.cid);
        const name = target[0]?.deserializeAttachment()?.name;
        if (!name) return;
        this.bans = [...this.bans.filter((b) => b !== m.cid), m.cid].slice(-200);
        await this.ctx.storage.put("bans", this.bans);
        if (this.cohosts.includes(m.cid)) {
          this.cohosts = this.cohosts.filter((x) => x !== m.cid);
          await this.ctx.storage.put("cohosts", this.cohosts);
        }
        for (const w of target) this.kickSocket(w);
        await this.event("host_removed_person");
        this.note(`${who} removed ${name} from the room`);
        this.broadcast();
        return;
      }
      case "delMsg": {
        // The host can delete any message; everyone can delete their own.
        const msg = this.chat.find((x) => x.id === m.id);
        if (!msg || !(host || (msg.cid && msg.cid === att.cid))) return;
        this.chat = this.chat.filter((x) => x !== msg);
        await this.ctx.storage.put("chat", this.chat);
        this.sendAll({ t: "chatDel", id: msg.id });
        await this.event("message_deleted", { by: host && msg.cid !== att.cid ? "host" : "author" });
        return;
      }
      case "clearChat": {
        if (!host) return;
        this.chat = [];
        await this.ctx.storage.put("chat", this.chat);
        this.sendAll({ t: "chatlog", msgs: [] });
        await this.event("chat_cleared");
        this.note(`${who} cleared the chat`);
        return;
      }
      default:
        return;
    }

    await this.save();
    this.broadcast();
    await this.resolveUpcoming();
  }

  // ---- Site admin (called from /api/admin) ----
  shut(ws, why) {
    try {
      ws.serializeAttachment({ ...(ws.deserializeAttachment() || {}), joined: false });
      ws.send(JSON.stringify({ t: why }));
      ws.close(4004, why);
    } catch {}
  }
  // Close (nobody can join, everyone is sent away) or reopen the room.
  // Has anyone ever used this room (and it isn't deleted)? Asking doesn't create anything.
  async exists() {
    return !!(this.host || this.hasData || this.state.current || this.state.queue.length || this.chat.length);
  }

  async adminClose(on) {
    this.closed = !!on;
    await this.ctx.storage.put("closed", this.closed);
    await this.touch(true);
    if (this.closed) for (const w of this.ctx.getWebSockets()) this.shut(w, "closed");
    if (this.closed) await this.pauseIfEmpty();
    await this.event(this.closed ? "admin_closed_room" : "admin_reopened_room");
    await this.reportNow();
    return { ok: true, closed: this.closed };
  }
  // Delete everything in the room now and send everyone away.
  async adminDelete() {
    for (const w of this.ctx.getWebSockets()) this.shut(w, "deleted");
    await this.event("admin_deleted_room");
    this.forget();
    try {
      await stats(this.env).roomGone(this.name);
    } catch {}
    await this.ctx.storage.deleteAll();
    this.state = { queue: [], current: null, playing: false, startedAt: 0, pausedPos: 0, history: [] };
    this.chat = [];
    this.host = null;
    this.bans = [];
    this.cohosts = [];
    this.pw = null;
    this.pwOk = [];
    this.closed = false;
    this.hasData = false;
    this.touched = 0;
    return { ok: true };
  }

  // Log + admin feed, tagged with this room.
  event(type, data = {}) {
    return report(this.env, type, { room: this.name, ...data });
  }

  // Tell the Stats object how this room is doing (people, what's playing) plus counts since
  // the last report. Batched: at most one report every few seconds per room.
  bump(key, n = 1) {
    this.pending[key] = (this.pending[key] || 0) + n;
    this.reportSoon();
  }
  // Count a song for "Top songs" (plays, adds, can't-play) in the next report.
  song(kind, it) {
    if (!it || this.pendingSongs.length >= 100) return;
    this.pendingSongs.push({ kind, id: it.id || "", title: String(it.title || "").slice(0, 200), channel: String(it.channel || "").slice(0, 100) });
    this.reportSoon();
  }
  reportSoon() {
    if (this.reportT || !this.name || this.gone || !this.hasData) return;
    this.reportT = setTimeout(() => this.reportNow(), 3000);
  }
  // The room was just deleted: don't put it back on the dashboard until someone joins again.
  forget() {
    clearTimeout(this.reportT);
    this.reportT = null;
    this.pending = {};
    this.pendingSongs = [];
    this.gone = true;
  }
  async reportNow() {
    this.reportT = null;
    if (this.gone) return;
    const counts = this.pending;
    const songs = this.pendingSongs;
    this.pending = {};
    this.pendingSongs = [];
    const sockets = this.ctx.getWebSockets();
    // Who's here, for the admin's room details (one entry per browser).
    const here = new Map();
    for (const w of sockets) {
      const a = w.deserializeAttachment() || {};
      if (!a.joined || !a.cid) continue;
      const prev = here.get(a.cid);
      here.set(a.cid, {
        name: a.name || "Guest", host: !!a.host || !!prev?.host, since: Math.min(a.joinedAt || Date.now(), prev?.since || Infinity),
        country: a.country || "", tz: a.tz || "", device: a.device || "", browser: a.browser || "", tabs: (prev?.tabs || 0) + 1,
      });
    }
    const info = {
      people: here.size,
      playing: this.state.current?.title || "",
      playingId: this.state.current?.id || "",
      queue: this.state.queue.length,
      hostHere: [...here.values()].some((p) => p.host),
      closed: !!this.closed,
      list: [...here.values()],
      recent: this.state.history.slice(0, 10).map((h) => ({ title: h.title, channel: h.channel, by: h.by })),
    };
    try {
      await stats(this.env).room(this.name, info, counts, songs);
    } catch {}
  }

  // A short message for one person (shown as a toast), e.g. "that's locked".
  notice(ws, text) {
    try {
      ws.send(JSON.stringify({ t: "notice", text }));
    } catch {}
  }

  kickSocket(ws) {
    try {
      ws.serializeAttachment({ ...(ws.deserializeAttachment() || {}), joined: false, kicked: true });
      ws.send(JSON.stringify({ t: "kicked" }));
      ws.close(4003, "removed");
    } catch {}
    this.pauseIfEmpty(ws);
  }

  tell(ws, text) {
    try {
      ws.send(JSON.stringify({ t: "error", text }));
    } catch {}
  }

  async importPlaylist(ws, who, url) {
    if (this.importing) return this.tell(ws, "Another playlist is being imported. Try again in a few seconds.");
    this.importing = true;
    try {
      const { source, name, items } = await loadPlaylist(this.env, url);
      const s = this.state;
      const room = MAX_QUEUE - s.queue.length;
      if (room <= 0) return this.tell(ws, "The queue is full (500 songs).");
      const take = items.slice(0, room);
      for (const it of take) {
        s.queue.push({
          key: crypto.randomUUID(),
          id: it.id || null,
          title: it.title,
          channel: it.channel,
          by: who,
          bycid: ws.deserializeAttachment()?.cid,
          src: source,
        });
      }
      if (!s.current) this.advance(Date.now());
      await this.save();
      this.bump("songs_added", take.length);
      this.bump(source === "spotify" ? "src_spotify" : "src_youtube", take.length);
      this.importing = false; // done importing; matching songs below can run alongside a new import
      const extra = items.length > take.length ? ` (the queue only had room for ${take.length})` : "";
      this.note(`${who} added ${take.length} songs from “${name}”${extra}`);
      ws.send(JSON.stringify({ t: "imported", count: take.length, name }));
      this.broadcast();
      await this.resolveUpcoming();
    } catch (e) {
      this.tell(ws, e instanceof UserError ? e.message : "Couldn't import that playlist. Try again.");
      this.bump("import_failed");
      await this.event("import_failed", { why: e instanceof UserError ? e.message : "unexpected error" });
    } finally {
      this.importing = false;
    }
  }

  advance(now) {
    this.reportSoon();
    const s = this.state;
    if (s.current) s.history = [s.current, ...s.history].slice(0, MAX_HISTORY);
    s.current = s.queue.shift() || null;
    if (s.current) {
      this.bump("played");
      this.song("plays", s.current);
    }
    s.playing = !!s.current;
    s.startedAt = now;
    s.pausedPos = 0;
    s.autoPaused = false;
  }

  // ---- Nobody listening: the room pauses itself ----
  // A song shouldn't keep "playing" in an empty room (the clock would run on, and the next person
  // would land mid-song or past its end). When the last person leaves, pause and remember it;
  // when someone joins again, carry on from the same spot.
  async pauseIfEmpty(leaving) {
    const s = this.state;
    if (!s.playing || !s.current) return;
    const anyone = this.ctx.getWebSockets().some((w) => w !== leaving && w.deserializeAttachment()?.joined);
    if (anyone) return;
    s.pausedPos = Math.max(0, (Date.now() - s.startedAt) / 1000);
    s.playing = false;
    s.autoPaused = true;
    await this.save();
    this.reportSoon();
  }
  async wakeUp(now) {
    const s = this.state;
    if (s.autoPaused && s.current) {
      // Paused because everyone left: play on from where it stopped.
      s.autoPaused = false;
      if (s.current.id) {
        s.startedAt = now - s.pausedPos * 1000;
        s.playing = true;
      }
      await this.save();
    } else if (s.playing && s.current) {
      // Left "playing" with nobody here (from before rooms paused themselves): start the song over.
      s.startedAt = now;
      s.pausedPos = 0;
      await this.save();
    }
  }

  // Find a YouTube video for a song queued by name (from Spotify).
  async findVideo(item) {
    const q = `${item.title} ${item.channel}`.trim();
    const cacheKey = "yt:" + q.toLowerCase();
    const known = await this.ctx.storage.get(cacheKey);
    if (known) return known;
    // Prefer the official album-art upload (same song as Spotify, no video intro or skits).
    const found = await ytSearch(this.env, q, 3, "songs", () => this.countMatch());
    const hit = found.find((f) => f.song) || found[0];
    if (hit) await this.ctx.storage.put(cacheKey, hit.id);
    return hit?.id || null;
  }

  // One more YouTube search for this room today; throws LimitError past MAX_MATCHES_PER_DAY.
  async countMatch() {
    const day = Math.floor(Date.now() / 86400000);
    let c = (await this.ctx.storage.get("matches")) || {};
    if (c.day !== day) c = { day, n: 0 };
    if (c.n >= MAX_MATCHES_PER_DAY) await this.event("room_match_limit");
    if (c.n >= MAX_MATCHES_PER_DAY) throw new LimitError("room match limit");
    try {
      await siteLimit(this.env, "match");
    } catch {
      throw new QuotaError("site match limit");
    }
    c.n++;
    await this.ctx.storage.put("matches", c);
  }

  // Match the current song (if needed) and the next one, so playback never waits long.
  async resolveUpcoming() {
    for (let guard = 0; guard < 5; guard++) {
      const s = this.state;
      const c = s.current;
      if (c && !c.id && !c.err) {
        if (this.resolving.has(c.key)) return;
        this.resolving.add(c.key);
        let id = null, quota = false, capped = false;
        try {
          id = await this.findVideo(c);
        } catch (e) {
          quota = e instanceof QuotaError;
          capped = e instanceof LimitError;
        }
        this.resolving.delete(c.key);
        if (s.current?.key !== c.key) continue; // someone skipped meanwhile
        if (id) {
          c.id = id;
          s.startedAt = Date.now();
          s.pausedPos = 0;
          s.playing = true;
        } else if (capped) {
          c.err = `This room has matched ${MAX_MATCHES_PER_DAY} Spotify songs on YouTube today, the daily limit. Paste YouTube links or skip.`;
          s.playing = false;
        } else if (quota) {
          c.err = "Today's YouTube search limit is used up, so Spotify songs can't be matched until tomorrow. Paste YouTube links or skip.";
          s.playing = false;
        } else {
          this.note(`Couldn't find “${c.title}” on YouTube, so it was skipped`);
          this.bump("match_failed");
          this.advance(Date.now());
        }
        await this.save();
        this.broadcast();
        continue;
      }

      // Look ahead one song.
      const n = s.queue[0];
      if (!n || n.id || n.err || this.resolving.has(n.key)) return;
      this.resolving.add(n.key);
      let id = null;
      try {
        id = await this.findVideo(n);
      } catch {}
      this.resolving.delete(n.key);
      const live = s.queue.find((q) => q.key === n.key);
      if (live && id) {
        live.id = id;
        await this.save();
        this.broadcast();
      }
      return;
    }
  }

  async webSocketClose(ws) {
    try {
      ws.close(1000, "bye");
    } catch {}
    const att = ws.deserializeAttachment() || {};
    this.broadcast(ws);
    this.reportSoon();
    await this.pauseIfEmpty(ws);
    if (!att.joined || !att.cid || this.bans.includes(att.cid)) return;
    const stillHere = () => this.ctx.getWebSockets().some((w) => w !== ws && w.deserializeAttachment()?.cid === att.cid);
    if (stillHere()) return; // another tab of the same browser is open
    // Wait a bit: a page refresh reconnects within a few seconds and shouldn't count as leaving.
    clearTimeout(this.leaving.get(att.cid));
    this.leaving.set(
      att.cid,
      setTimeout(() => {
        this.leaving.delete(att.cid);
        if (!stillHere()) this.note(`${att.name} left`);
      }, 10000)
    );
  }

  async webSocketError(ws) {
    this.broadcast(ws);
    await this.pauseIfEmpty(ws);
  }

  // One entry per browser that has joined, even with several tabs open.
  peerList(leaving) {
    const byCid = new Map();
    for (const w of this.ctx.getWebSockets()) {
      if (w === leaving) continue;
      const a = w.deserializeAttachment() || {};
      if (!a.joined) continue;
      byCid.set(a.cid || Math.random(), { name: a.name || "Guest", cid: a.cid || "" });
    }
    return [...byCid.values()];
  }

  broadcast(leaving) {
    const sockets = this.ctx.getWebSockets().filter((w) => w !== leaving);
    const peers = this.peerList(leaving);
    const msg = JSON.stringify({ t: "state", ...this.roles(), s: this.state, peers, now: Date.now() });
    for (const w of sockets) {
      if (this.pw && !w.deserializeAttachment()?.joined) continue; // still at the password screen
      try {
        w.send(msg);
      } catch {}
    }
  }
}

// One per visitor (keyed by IP address): counts recent requests for the limits in IP_LIMITS.
// Only timestamps are kept, never the address itself, and they're deleted a day later.
export class Limiter extends DurableObject {
  async hit(rules) {
    const now = Date.now();
    this.data ??= (await this.ctx.storage.get("d")) || {};
    const d = this.data;
    for (const r of rules) d[r.k] = (d[r.k] || []).filter((t) => t > now - r.ms);
    for (const r of rules) {
      if (d[r.k].length >= r.max) return { ok: false, retry: Math.ceil((d[r.k][0] + r.ms - now) / 1000) };
    }
    for (const r of rules) d[r.k].push(now);
    await this.ctx.storage.put("d", d);
    await this.ctx.storage.setAlarm(now + 86400000);
    return { ok: true };
  }

  // Same check as hit(), without counting.
  async peek(rules) {
    const now = Date.now();
    this.data ??= (await this.ctx.storage.get("d")) || {};
    for (const r of rules) {
      const t = (this.data[r.k] || []).filter((x) => x > now - r.ms);
      if (t.length >= r.max) return { ok: false, retry: Math.ceil((t[0] + r.ms - now) / 1000) };
    }
    return { ok: true };
  }

  async alarm() {
    this.data = null;
    await this.ctx.storage.deleteAll();
  }
}

// ---------- Stats (admin dashboard) ----------

// Days for the dashboard follow YouTube's quota day, which resets at midnight Pacific time.
const quotaDay = (t = Date.now()) => new Date(t).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
const COUNTERS = [
  "rooms_opened", "joins", "songs_added", "messages", "searches", "quota_units", "limited", "played",
  "src_search", "src_link", "src_again", "src_youtube", "src_spotify",
  "unplayable", "lyrics_found", "lyrics_missing", "lyrics_down", "search_failed", "import_failed", "match_failed",
  "report_room", "report_message",
];
const JOIN_LOG_DAYS = 30;

// One object for the whole site: what each room last reported, daily totals and an event feed.
// Holds room names and numbers only; no chat, names of people or IP addresses.
export class Stats extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS rooms (name TEXT PRIMARY KEY, people INTEGER, playing TEXT, queue INTEGER,
      host_here INTEGER, closed INTEGER, last_active INTEGER, first_seen INTEGER)`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS daily (day TEXT, key TEXT, n INTEGER, PRIMARY KEY (day, key))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, type TEXT, room TEXT, detail TEXT, n INTEGER)");
    // Added later: room details. (ALTER for the copy already deployed.)
    const cols = new Set(this.sql.exec("PRAGMA table_info(rooms)").toArray().map((c) => c.name));
    for (const [c, type] of [["peak", "INTEGER DEFAULT 0"], ["played", "INTEGER DEFAULT 0"], ["messages", "INTEGER DEFAULT 0"], ["people_json", "TEXT"], ["recent_json", "TEXT"], ["playing_id", "TEXT"]]) {
      if (!cols.has(c)) this.sql.exec(`ALTER TABLE rooms ADD COLUMN ${c} ${type}`);
    }
    this.sql.exec(`CREATE TABLE IF NOT EXISTS joins (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, room TEXT, name TEXT,
      country TEXT, tz TEXT, device TEXT, browser TEXT, host INTEGER)`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS joins_at ON joins (at)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS songs (day TEXT, k TEXT, title TEXT, channel TEXT, plays INTEGER DEFAULT 0,
      adds INTEGER DEFAULT 0, fails INTEGER DEFAULT 0, PRIMARY KEY (day, k))`);
  }

  // One row per person joining a room (not refreshes), kept JOIN_LOG_DAYS days.
  join(j) {
    const now = Date.now();
    this.sql.exec(
      "INSERT INTO joins (at, room, name, country, tz, device, browser, host) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      now, String(j.room || ""), String(j.name || "").slice(0, 24), String(j.country || ""), String(j.tz || ""),
      String(j.device || ""), String(j.browser || ""), j.host ? 1 : 0
    );
    this.sql.exec("DELETE FROM joins WHERE at < ?", now - JOIN_LOG_DAYS * 86400000);
  }

  joinLog(q, limit) {
    const like = "%" + String(q || "").toLowerCase().slice(0, 40) + "%";
    return this.sql
      .exec("SELECT * FROM joins WHERE lower(name) LIKE ? OR room LIKE ? OR country LIKE ? ORDER BY at DESC LIMIT ?", like, like, like, Math.min(500, limit || 200))
      .toArray();
  }

  count(counts) {
    const day = quotaDay();
    for (const [k, n] of Object.entries(counts || {})) {
      if (!COUNTERS.includes(k) || !(n > 0)) continue;
      this.sql.exec("INSERT INTO daily (day, key, n) VALUES (?, ?, ?) ON CONFLICT (day, key) DO UPDATE SET n = n + excluded.n", day, k, n);
    }
  }

  room(name, info, counts, songs) {
    if (!name) return;
    const now = Date.now();
    counts = counts || {};
    this.sql.exec(
      `INSERT INTO rooms (name, people, playing, queue, host_here, closed, last_active, first_seen, peak, played, messages, people_json, recent_json, playing_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET people = excluded.people, playing = excluded.playing, queue = excluded.queue,
       host_here = excluded.host_here, closed = excluded.closed, last_active = excluded.last_active,
       peak = MAX(COALESCE(peak, 0), excluded.peak), played = COALESCE(played, 0) + excluded.played,
       messages = COALESCE(messages, 0) + excluded.messages, people_json = excluded.people_json, recent_json = excluded.recent_json,
       playing_id = excluded.playing_id`,
      name, info.people | 0, String(info.playing || "").slice(0, 200), info.queue | 0, info.hostHere ? 1 : 0, info.closed ? 1 : 0, now, now,
      info.people | 0, counts.played | 0, counts.messages | 0, JSON.stringify((info.list || []).slice(0, 25)), JSON.stringify((info.recent || []).slice(0, 10)),
      /^[\w-]{11}$/.test(info.playingId || "") ? info.playingId : ""
    );
    this.count(counts);
    // Most people listening at once today, across the site.
    const live = this.sql.exec("SELECT COALESCE(SUM(people), 0) AS n FROM rooms WHERE people > 0 AND last_active > ?", now - 10 * 60000).one().n;
    this.sql.exec("INSERT INTO daily (day, key, n) VALUES (?, 'peak_people', ?) ON CONFLICT (day, key) DO UPDATE SET n = MAX(n, excluded.n)", quotaDay(now), live);
    const day = quotaDay(now);
    for (const t of songs || []) {
      if (!["plays", "adds", "fails"].includes(t.kind) || !t.title) continue;
      const k = t.id || "t:" + t.title.toLowerCase();
      this.sql.exec(
        `INSERT INTO songs (day, k, title, channel, ${t.kind}) VALUES (?, ?, ?, ?, 1)
         ON CONFLICT (day, k) DO UPDATE SET ${t.kind} = ${t.kind} + 1, title = excluded.title, channel = excluded.channel`,
        day, k, t.title, t.channel || ""
      );
    }
  }

  roomGone(name) {
    this.sql.exec("DELETE FROM rooms WHERE name = ?", name);
  }

  // Repeats of the same event in the same room within a minute are counted on one row.
  event(type, room, data) {
    const now = Date.now();
    const { room: _r, ...rest } = data || {};
    const detail = JSON.stringify(rest);
    if (type === "person_limited" || type === "ip_limited") this.count({ limited: 1 });
    const last = this.sql.exec("SELECT id, at, detail FROM events WHERE type = ? AND room = ? ORDER BY id DESC LIMIT 1", type, room).toArray()[0];
    if (last && now - last.at < 60000 && last.detail === detail) {
      this.sql.exec("UPDATE events SET n = n + 1, at = ? WHERE id = ?", now, last.id);
    } else {
      this.sql.exec("INSERT INTO events (at, type, room, detail, n) VALUES (?, ?, ?, ?, 1)", now, type, room, detail);
      this.sql.exec("DELETE FROM events WHERE id <= (SELECT MAX(id) FROM events) - 500");
    }
  }

  dashboard() {
    const now = Date.now();
    const days = [];
    for (let i = 6; i >= 0; i--) days.push(quotaDay(now - i * 86400000));
    const daily = {};
    for (const d of days) daily[d] = Object.fromEntries(COUNTERS.map((k) => [k, 0]));
    for (const d of days) daily[d].peak_people = 0;
    for (const r of this.sql.exec("SELECT day, key, n FROM daily WHERE day >= ?", days[0])) {
      if (daily[r.day]) daily[r.day][r.key] = r.n;
    }
    // Old rows aren't needed after a month.
    this.sql.exec("DELETE FROM daily WHERE day < ?", quotaDay(now - 31 * 86400000));
    this.sql.exec("DELETE FROM songs WHERE day < ?", quotaDay(now - 31 * 86400000));
    this.sql.exec("DELETE FROM joins WHERE at < ?", now - JOIN_LOG_DAYS * 86400000);

    // Visitors: joins grouped by country, timezone, device and browser, for today / 7 / 30 days.
    const since = { today: now - 86400000, week: now - 7 * 86400000, month: now - 30 * 86400000 };
    const visitors = {};
    for (const [range, t] of Object.entries(since)) {
      visitors[range] = { total: this.sql.exec("SELECT COUNT(*) AS n FROM joins WHERE at > ?", t).one().n };
      for (const dim of ["country", "tz", "device", "browser"]) {
        visitors[range][dim] = this.sql
          .exec(`SELECT ${dim} AS v, COUNT(*) AS n FROM joins WHERE at > ? GROUP BY ${dim} ORDER BY n DESC LIMIT 12`, t)
          .toArray();
      }
    }
    const top = (col) =>
      this.sql.exec(`SELECT title, channel, ${col} AS n FROM songs WHERE day = ? AND ${col} > 0 ORDER BY ${col} DESC LIMIT 10`, days[6]).toArray();
    const fails7 = this.sql
      .exec("SELECT title, channel, SUM(fails) AS n FROM songs WHERE day >= ? AND fails > 0 GROUP BY k ORDER BY n DESC LIMIT 10", days[0])
      .toArray();
    // A room that hasn't reported for 10 minutes while "busy" probably shut down without saying so.
    const rooms = this.sql
      .exec("SELECT * FROM rooms ORDER BY (people > 0) DESC, last_active DESC LIMIT 100")
      .toArray()
      .map((r) => ({ ...r, people: r.people > 0 && now - r.last_active > 10 * 60000 ? 0 : r.people }));
    const totals = this.sql.exec("SELECT COUNT(*) AS rooms, SUM(people) AS people FROM rooms WHERE people > 0 AND last_active > ?", now - 10 * 60000).toArray()[0];
    return {
      now,
      today: days[6],
      days,
      daily,
      quotaLimit: 10000,
      rooms,
      roomCount: this.sql.exec("SELECT COUNT(*) AS n FROM rooms").one().n,
      live: { rooms: totals.rooms || 0, people: totals.people || 0 },
      events: this.sql.exec("SELECT * FROM events ORDER BY at DESC LIMIT 100").toArray(),
      visitors,
      songs: { played: top("plays"), added: top("adds"), cantPlay: fails7 },
      joinLogDays: JOIN_LOG_DAYS,
    };
  }
}

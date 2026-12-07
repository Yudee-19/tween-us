# Making ’Tween Us (formerly Song Queue) public — plan

Status: **in progress** (written 2026-12-06, updated 2026-12-06). Room clean-up, abuse limits,
host controls and moderation basics are built and **deployed** (2026-12-06, version 831c794b).
Still open: YouTube quota increase, the Spotify decision, EU consent / youtube-nocookie,
lawyer review. Anyone with a room link can join, and one YouTube API key serves everyone.

## Done (deployed 2026-12-06)

- [x] **Room clean-up.** A Durable Object alarm deletes a room (queue, history, chat, host,
  removed people, cached `yt:` matches) 30 days after the last join, message or queue change.
  If someone still has the room open when it fires, it waits another 30 days. Rooms made
  earlier get an alarm the next time they're opened (rooms nobody opens again keep their old
  data; there's no way to list them). Test locally with
  `npx wrangler dev --var ROOM_IDLE_SECONDS:20`.
- [x] **Abuse limits.** Per person per room (sliding windows): chat 5 per 5 s / 30 a minute,
  reactions 10 per 5 s, adding songs 10 per 10 s / 40 per 10 min, imports 3 per 10 min,
  playback (play/pause/seek/skip) 8 per 10 s, queue edits 30 per 10 s. Max **20 people**
  (40 tabs) per room, with a "This room is full" screen. Spotify matching: max 40 YouTube
  searches per room per day. Per IP (a small `Limiter` Durable Object, timestamps only,
  deleted after a day): `/api/search` 6 a minute and **40 a day** (cached searches are free),
  `/api/lookup` 20 a minute, `/api/lyrics` 30 a minute.
- [x] **Host controls.** The first person to join a room is its host, proven by a secret
  host key in their browser (`sq-key`; the visible browser id `cid` isn't enough). In the
  Room panel the host can lock Playback (skip, seek, pause, play now), Clear queue, and
  Reorder (moving or removing other people's songs), remove a person (two taps; their
  browser id is kept out of the room), and clear chat. The locks and Clear chat live under
  the gear (Room settings) in the top right; guests see the same switches read-only. Others see who the host is and what's
  locked, locked controls are dimmed, and trying one explains why. The Room panel now also
  shows on phones (Chat tab).
- [x] **Moderation basics.** The host can delete any chat message, everyone can delete their
  own. "Report" (Room panel, and beside other people's messages) opens an email to
  7.yudee@gmail.com with the room link and the message filled in.
- [x] Privacy Policy updated for the host key and removed browser ids.
- [x] **Event logs** for checking on things: one JSON line per event, `sq_event` = `room_opened`,
  `host_lock`, `host_removed_person`, `message_deleted`, `chat_cleared`, `room_full`,
  `person_limited`, `ip_limited`, `room_match_limit`, `youtube_quota_used_up`, `room_deleted`.
  No IPs or chat text. See them in the Cloudflare dashboard (Workers & Pages → song-queue →
  Observability / Logs, search `sq_event`) or live with `npx wrangler tail song-queue`.

- [x] **Admin dashboard** at `/admin` (deployed 2026-12-06; additions deployed 2026-12-07). Sign in with the
  `ADMIN_PASSWORD` secret (cookie for 30 days; 5 tries a minute). Shows live rooms (people,
  what's playing, host here or away), YouTube quota used today (counted from our own API
  calls, per Pacific day), rooms opened / joins / songs / messages / searches / limits hit for
  the last 7 days, and the moderation and limits feed. Close (send everyone away, refuse
  joins until reopened) or delete any room, from its row or by pasting a room link. Data
  lives in a `Stats` Durable Object.
  - Added 2026-12-07: click a room for who's in it now (name, host, joined, country, timezone,
    device/browser), its age, peak, songs played, messages and last 10 songs; peak listeners;
    visitors by country / timezone / device / browser (today, 7, 30 days); top played and
    added songs, where songs came from; problems (unplayable videos, lyrics hit rate, failed
    searches / imports, unmatched Spotify songs); Report-link clicks; and a **30-day join log**
    (name, room, time, country, timezone, device). Privacy Policy updated for the join log.

- [x] **Renamed to ’Tween Us** (deployed 2026-12-07, version 14b27717): new address tweenus.yudee.app; sang.yudee.app and
  workers.dev hand visitors over with their name and host key. Logo (two records), app icons,
  share image (`public/og.png`) and share tags on every page.

- [x] **Security review fixes** (2026-12-08): people are identified by an id made from their
  browser's private key (copying someone's visible id gains nothing; it can't change after
  joining, so limits and bans hold); IPv6 visitors counted per /64 network; site-wide caps on
  searches (`SEARCH_DAILY_CAP`, default 80/day), Spotify matching (`MATCH_DAILY_CAP`, 15/day)
  and wrong admin passwords (40/hour); per-visitor limit on opening room connections (30/min);
  seek capped; "ended" rate-limited; playlist import stops after 10 pages; rooms nobody joined
  stay out of the admin list; security headers (CSP, no framing, nosniff) on every page.

- [x] **Room features** (2026-12-08): join with a code (homepage box and `/join?code=`; the
  code is the room name), room password set by the host (stored as a salted hash; new people
  only; nothing from the room is sent before it's entered), hand over host and co-hosts (up to
  10; co-hosts lock, remove people and manage chat; only the host manages roles and the
  password), and chat replies, @mentions and "typing…".

Known limits: a removed person can come back with a new browser id (another browser or
Incognito); the room password is new (2026-12-08); if the host loses their browser data the room has no
host (locks stay as they were).

The core (rooms, sync, chat, imports) already scales: every room is its own Durable Object.
What breaks or gets risky with strangers is below, most important first.

## 1. Must fix before sharing widely

- **YouTube search quota (biggest issue).** The key allows ~10,000 units/day; a search costs
  100, so ~**100 searches a day for everyone combined**. Spotify imports also spend one search
  per song as it's matched. Strangers would exhaust it within hours.
  - Apply to Google for a quota increase (free, but an audit against the YouTube API Services
    Terms; days to weeks).
  - Use a custom domain so the Worker's Cache API stores repeat searches (it's a no-op on
    `workers.dev`).
  - ~~Per-user / per-room search rate limits~~ (done: per IP and per room); keep "paste a
    link" as the fallback.
- **Spotify import reads Spotify's public embed page.** Fine for personal use, against
  Spotify's terms for a public product, and can break without notice. Before launch: drop it,
  or switch to the official API with each user signing in to Spotify (OAuth).
- ~~**Rooms are kept forever.**~~ Done: deleted after 30 days without activity (see above).
- **Privacy policy + terms of use.** The site stores chat messages and a random browser id
  (`localStorage`). A privacy policy is also required by the YouTube API terms. Keep the
  LRCLIB credit for lyrics.
  - **Drafts exist** (2026-12-06) on the design canvas, row "Legal pages — draft for public
    launch": Privacy Policy, Terms of Use, Community Guidelines, Copyright & Takedown
    (https://claude.ai/artifact/7XsbBBsM1mZymisixhLJao#artboard-Privacy). They describe what
    the app does today and include YouTube's required wording. Filled in for a single
    developer in India (yudee, 7.yudee@gmail.com, yudee.dev, x.com/yudeeboi; Indian law; dated
    6 Dec 2026), with DPDP Act 2023 rights, under-18 parental permission and an IT Rules 2021
    Grievance Officer (24 h acknowledgement, 15-day resolution). **On the site** (not yet
    deployed) at `/privacy`, `/terms`, `/guidelines`, `/copyright`, linked from the homepage
    footer. Still to do: consider youtube-nocookie + a consent prompt for EU/UK, lawyer
    review. (The 30-day room cleanup they promise is built.)
- **Homepage** at `/` (desktop + phone layouts, from the canvas "Homepage · final"); `/new`
  makes a room; room links `/?r=name` still open the room directly.

## 2. So strangers can't ruin rooms

- **Home page:** "Create a room" / "Join with a code" instead of a random name in the URL.
- **Host controls:** done (lock skip / clear / reorder, remove people). Not built: room password.
- **Abuse limits:** done (see above).
- **Moderation:** done (report by email, host deletes messages or clears chat).

## 3. Cost (Cloudflare)

- Free plan: ~100,000 requests/day. WebSocket messages count (hibernation API bills them at a
  20:1 ratio), so a few busy rooms could hit it.
- Workers Paid: **$5/month**, which covers far more traffic.

## 4. Nice to have

Own name and domain, usage dashboard (active rooms, searches used), error alerts
(observability is already on in `wrangler.jsonc`).

## Suggested order

1. ~~Home page with create/join, host controls, abuse limits, room cleanup.~~ Done
   (create; "join with a code" not built).
2. Search quota protection + custom domain; apply for the YouTube quota increase.
3. Decide on Spotify; write privacy policy and terms.

Estimate: 2–3 working sessions; the Google review runs in parallel.

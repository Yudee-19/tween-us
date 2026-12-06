# Making Song Queue public — plan

Status: **planned, not started** (written 2026-12-06). Today the site is for personal use:
anyone with a room link can join, rooms are random names in the URL, and one YouTube API
key serves everyone.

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
  - Per-user / per-room search rate limits; keep "paste a link" as the fallback.
- **Spotify import reads Spotify's public embed page.** Fine for personal use, against
  Spotify's terms for a public product, and can break without notice. Before launch: drop it,
  or switch to the official API with each user signing in to Spotify (OAuth).
- **Rooms are kept forever.** Add cleanup: a Durable Object alarm that deletes a room's state
  and chat after ~30 days without activity.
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
    footer. Still to do: build the 30-day room cleanup they promise, consider youtube-nocookie
    + a consent prompt for EU/UK, lawyer review.
- **Homepage** at `/` (desktop + phone layouts, from the canvas "Homepage · final"); `/new`
  makes a room; room links `/?r=name` still open the room directly.

## 2. So strangers can't ruin rooms

- **Home page:** "Create a room" / "Join with a code" instead of a random name in the URL.
- **Host controls:** the creator (identified by a host token kept in their browser) can lock
  skip / clear / reorder, remove people, and optionally set a room password.
- **Abuse limits:** caps per person per minute on chat messages, songs added and imports, plus
  a max room size. (Some light limits exist: chat 400 ms, reactions 200 ms, queue 500 songs.)
- **Moderation:** report a message, host can clear chat.

## 3. Cost (Cloudflare)

- Free plan: ~100,000 requests/day. WebSocket messages count (hibernation API bills them at a
  20:1 ratio), so a few busy rooms could hit it.
- Workers Paid: **$5/month**, which covers far more traffic.

## 4. Nice to have

Own name and domain, usage dashboard (active rooms, searches used), error alerts
(observability is already on in `wrangler.jsonc`).

## Suggested order

1. Home page with create/join, host controls, abuse limits, room cleanup.
2. Search quota protection + custom domain; apply for the YouTube quota increase.
3. Decide on Spotify; write privacy policy and terms.

Estimate: 2–3 working sessions; the Google review runs in parallel.

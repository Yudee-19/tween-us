# ’Tween Us

(Formerly Song Queue.) Live at https://tweenus.yudee.app. The old address, sang.yudee.app,
and the workers.dev one send people to the new address and bring their saved name and host key
along (`movedPage` in `src/index.js`, `public/carry.js`).

A shared YouTube song queue. Open a room, send the link to a friend, and you can both
search for songs, add them, reorder them, and skip. Every browser in the room plays the
same song at the same point.

It runs as a single Cloudflare Worker:

- `public/`: the website (served as static assets)
- `src/index.js`: the Worker. It has `/api/search` (YouTube search; the API key stays on
  the server), `/api/lookup` (gets a video's title from a pasted link), and one Durable
  Object per room that keeps the queue and syncs everyone over a WebSocket.

## 1. Get a YouTube API key (for search)

1. Go to https://console.cloud.google.com/ and create a project (or pick one).
2. Open **APIs & Services → Library**, search for **YouTube Data API v3**, and click **Enable**.
3. Open **APIs & Services → Credentials → Create credentials → API key**, then copy the key.
4. Optional but a good idea: edit the key and, under API restrictions, allow only the YouTube Data API v3.

The free quota is 10,000 units a day, and each search costs 100, so you get about
**100 searches a day**. Pasting a YouTube link uses no quota, and it still works when
there is no key at all.

## 2. Run it locally

```powershell
npm install
```

Create a file named `.dev.vars` in this folder (it's ignored by git) containing:

```
YOUTUBE_API_KEY=your-key-here
```

```powershell
npx wrangler dev
```

Then open http://localhost:8787. To test with two people, open the same `?r=...` URL in
two browser windows.

## 3. Deploy to Cloudflare

```powershell
npx wrangler login
```

```powershell
npx wrangler secret put YOUTUBE_API_KEY
```

```powershell
npx wrangler deploy
```

Wrangler prints your URL, for example `https://song-queue.<your-subdomain>.workers.dev`.
Open it, click **Copy invite link**, and send that link to your friend.

This needs **Workers** (not Pages), because rooms use a Durable Object. The SQLite-backed
Durable Objects used here are included in the free Workers plan.

## Playlists

Paste a playlist or album link into the search box to add up to 200 songs at once:

- **YouTube / YouTube Music** playlists and albums. These are read with the YouTube API
  and cost about 1 quota unit per 50 songs. Auto-generated mixes and radio stations
  (links whose `list=` starts with `RD`) can't be imported.
- **Spotify** playlists and albums, including Spotify's own playlists. The song names
  are read from Spotify's public embed page (no Spotify account or key needed). Each
  song is matched to a YouTube video only when it's next up, so each matched song costs
  one search (100 units), and songs nobody reaches cost nothing. Matches are remembered
  per room. If Spotify changes its embed page, Spotify import stops working (YouTube
  import is unaffected).

## Notes

- **Sound:** turn on **Sound on this device** only where you want to hear the music. If
  you're sitting together, turn it off on all but one device.
- Some videos (mostly official music videos from some labels) don't allow playback on
  other sites. Those are skipped automatically, with a message.
- **Host:** whoever joins a new room first is its host (their browser keeps a secret host
  key). The host can lock playback, clearing and reordering for everyone else, remove
  people, delete messages and clear chat, from the Room panel.
- **Limits:** up to 20 people per room; per-person rate limits on chat, adding, imports and
  skipping; per-visitor limits on search (6 a minute, 40 a day), link lookups and lyrics.
- **Clean-up:** a room is deleted 30 days after its last activity. To try it locally:
  `npx wrangler dev --var ROOM_IDLE_SECONDS:20`.
- **Admin dashboard:** `/admin`, signed in with the `ADMIN_PASSWORD` secret
  (`npx wrangler secret put ADMIN_PASSWORD`; locally, put it in `.dev.vars`). Live rooms,
  YouTube quota, daily totals, the moderation feed, and close / delete for any room.
- Anyone who has a room link can join that room. Room names are random, so they're hard
  to guess, but don't post a link publicly if you want to keep the room to yourselves.

## Brand files

- `public/logo.svg` (two records, used in page headers) and `public/icon.svg` (app icon / favicon).
- `public/og.png`: the 1200×630 image shown when a link is shared (X, WhatsApp, LinkedIn, Discord…).
  Its source is `brand/og.html`. After changing it or the icon, run `python brand/render.py`
  (uses Chrome or Edge) to re-make `og.png` and the PNG icons.
- Name font: Bricolage Grotesque 800, lowercase, with a pink apostrophe: ’tween us.

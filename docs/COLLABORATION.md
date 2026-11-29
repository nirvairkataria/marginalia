# Live collaboration

Marginalia can sync your whole library between your own devices (see *Sync my library* below), and share a note live: everyone with the link edits it together in
real time (text, maths, code, graphs and ink), sees each other's cursors, and
keeps working offline. Edits made offline merge when you reconnect.

It runs on **your own relay on Cloudflare's free plan**. There's no server for
you to look after and nothing to pay. The relay can't read your notes:
everything is encrypted in the app with a key that only exists in the share
link.

## How it works

```
 Your app ──encrypted──▶ Relay (Cloudflare) ◀──encrypted── Classmate's app
     │                    keeps the updates                     │
     └──── your library folder / OneDrive (works offline) ──────┘
```

- **The relay.** Each shared note is a tiny room on the relay: a Cloudflare
  *Durable Object*. The relay passes each change to everyone connected and
  stores it, so people who open the note later, or come back online, catch
  up. Every few hundred changes the app replaces the stored history with one
  compact copy.
- **The link.** A link looks like
  `https://nirvairkataria.github.io/marginalia/#join=<relay>~<room>~<key>~<edit token>`.
  - Everything after `#` stays in the browser and is never sent to GitHub,
    Cloudflare or anyone else.
  - The *Can view* link leaves out the edit token, so the relay refuses
    changes from it.
- **Phones.** Opening either link on a phone shows the note in the Marginalia
  Viewer, updating live. On the desktop app, paste the link with the ⇄ button
  next to **New note**.
- **Offline.** It keeps working:
  - Each note also lives on your device and in your library folder.
  - If the relay is unreachable, you keep editing.
  - The app uploads what you changed, and downloads what others changed, when
    it reconnects.
  - Shared notes you don't have open catch up in the background every few
    minutes.
- **Undo** only undoes your own changes.

## Set up the relay (once, about 5 minutes)

You need [Node.js](https://nodejs.org) (the LTS installer) and a free Cloudflare account.

1. **Create a Cloudflare account** at <https://dash.cloudflare.com/sign-up>. The free plan is enough, and no card is needed.
2. **Pick your workers.dev subdomain.** In the dashboard, open **Workers & Pages**. The first time, Cloudflare asks you to choose a subdomain, e.g. `nirvair`; your relay will be at `marginalia-relay.nirvair.workers.dev`.
3. **Get the code.** Download or clone this repository, open a terminal in the `sync-server` folder, and run:

   ```bash
   npm install
   ```

4. **Log in.** This opens your browser to allow Wrangler (Cloudflare's tool) to use your account:

   ```bash
   npx wrangler login
   ```

5. **Deploy:**

   ```bash
   npm run deploy
   ```

   It prints the address, e.g. `https://marginalia-relay.nirvair.workers.dev`. Open it in a browser: it should say *Marginalia relay is running.*
6. **Point the app at it.** In Marginalia, go to **Settings → Live collaboration**:
   - Paste the address into **Relay address**.
   - Set **Your name**, which is shown next to your cursor.
   - Your classmates only need the app (or a phone), not their own relay: your links point at yours.
7. **Share a note.** Open a note, go to the **⋯** menu → **Share live…** → **Start sharing**, and send the link.

To update the relay after pulling a newer version, run `npm run deploy` in `sync-server` again.

### Free plan limits

The Workers free plan (as of 2026) allows **100,000 requests a day**. Each
connection and each message counts, which is far more than a class group
editing notes uses. Durable Objects on the free plan include SQLite storage, and
each room stores only encrypted note updates. If you ever went over, sharing
would pause until the next day (UTC). Cloudflare doesn't charge you on the free
plan.

## Sync my library (all your notes on all your devices)

With the relay set up, **Settings → Sync my library → Turn on** keeps your notes the same on every device:
- notes, folders, *Recently deleted*, and live-sharing links
- on another PC, your tablet and your phone
- end-to-end encrypted, the same way as sharing

To add a device, click **Add a device…** and either:
- **Tablet or phone:** scan the QR code with the camera. It opens the Marginalia Viewer with your whole library, kept up to date (read-only for now).
- **Another PC:** copy the link and paste it in Marginalia there: **Settings → Sync my library → Link to my library…**. That PC's own notes are added to the library too.

How it works and stays within the free plan:
- **Note list.** The list of notes, folders and titles syncs through one encrypted library room for as long as the app is open.
- **Note contents.** Each note's content has its own room on your relay, worked out from the library's secret, so the rooms can't be found or read without the link.
  - The note you have open syncs live with your other devices.
  - Other notes sync in the background only when their "last changed" time differs from when this device last synced them.
- **Offline.** It works offline: changes are kept and merge when you reconnect, like everything else in Marginalia. It also works alongside the library folder (OneDrive).
- **Turn off on this device** stops syncing there. Your notes stay on that device and on your others.
- **The link opens your whole library.** Keep it to yourself, like a password.

## Stop sharing

Use **⋯ → Share live… → Stop sharing**:

- **On your own device only**, the note just stops syncing live, and everyone keeps their copy.
- **"Also delete the shared copy"** (if you created the share) deletes it from the relay. The links stop working and everyone is disconnected, but each person keeps the copy they had.

## Privacy

- **What the relay can see:** room ids, message sizes and timing, and connecting IP addresses (as any web server does).
- **What it can't see:** note contents, titles, names or cursors. All of those are encrypted with AES-256-GCM in the app.
- **Who can read the note:** anyone who has the link, so share it like you would a password.
- **Where the link is kept:** the app stores it with the note (and in your library folder, so your other devices join automatically).

## Developing

```bash
cd sync-server
npm install
npm run dev                # relay on http://localhost:8787
```

In the app, set the relay address to `localhost:8787`. The protocol is
documented at the top of `sync-server/src/index.ts`, and the app side is in
`src/collab/`.

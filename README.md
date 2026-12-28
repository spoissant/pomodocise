# 🍅 Pomodocise

A Pomodoro timer that gets you off your chair. Every break proposes an exercise (push-ups, plank, rowing…),
you log what you actually did, and the next targets adapt to you. Same tomato, faces and sounds as the
single-file proof of concept, now as a small local Node app that keeps its data in SQLite.

## Run it

You need **Node.js 22.13 or newer** (`node -v` to check; `brew install node` or https://nodejs.org to get it).
There are no packages to install.

```bash
git clone git@github.com:spoissant/pomodocise.git
cd pomodocise
npm start
```

Then open **http://localhost:4747** and pin the tab. Stop the server with Ctrl+C.

- Other port: `PORT=4848 npm start`
- Keep the data elsewhere: `POMODOCISE_DATA=~/Documents/pomodocise npm start`
- Run the tests: `npm test`

## What's new compared to the proof of concept

- **Data lives in SQLite** (`data/pomodocise.db`), not in the browser. Clearing the browser loses nothing.
- **The timer survives a reload or a closed tab.** Come back and it picks up where it was. If a focus
  session ended while the tab was closed, it still counts and your break starts when you return.
- **Long break** every 4th pomodoro (both numbers are in ⚙ Settings, or turn long breaks off there). The dots under the clock show where you are.
- **Repeating daily schedule**: ⚙ → Start → "Every work day", pick the days and hours. Outside those hours
  the tomato waits and starts by itself at the next session. In this mode ■ Stop means "done for today".
- **Your own exercise list**: add, edit, disable or delete exercises on the Manage page
  (📊 → "History, exercises & backups", or ⚙ → "Edit exercises…"). History stays when you delete one.
- **"＋ One more"** after logging, for long breaks.
- **History**: see and fix every logged challenge on the Manage page.
- **Export & backups**: JSON (everything, re-importable) and CSV (for spreadsheets); an automatic
  backup every day, the newest 14 kept in `data/backups/`, plus a "Back up now" button.
- Only one tab runs the timer. A second tab says so and offers to take over, so nothing gets logged twice.

## Bring your data from the proof of concept

The old version kept everything in the browser's storage for that HTML file. To move it over:

1. Open the old `tomato-pomodoro.html` in the browser (or app) you used it in.
2. Open the developer console (Chrome: ⌥⌘J, Safari: ⌥⌘C) and paste:
   ```js
   (() => { const d = {}; for (const k of ['tomato.settings', 'tomato.log', 'tomato.focus']) d[k] = localStorage.getItem(k);
     const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(d)], { type: 'application/json' }));
     a.download = 'tomato-poc-data.json'; a.click(); })();
   ```
   It downloads `tomato-poc-data.json`.
3. In Pomodocise, go to Manage → Export & backups → Import, pick that file, keep "Merge", press Import.

Importing the same file twice doesn't create duplicates.

## Start it automatically when you log in (macOS, optional)

Handy with the daily schedule. Create `~/Library/LaunchAgents/local.pomodocise.plist`, replacing both paths
(`which node` gives the first one):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>local.pomodocise</string>
  <key>ProgramArguments</key><array>
    <string>/opt/homebrew/bin/node</string>
    <string>--disable-warning=ExperimentalWarning</string>
    <string>/Users/YOU/pomodocise/server.js</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>/tmp/pomodocise.log</string>
</dict></plist>
```

Then `launchctl load ~/Library/LaunchAgents/local.pomodocise.plist`. To stop it: `launchctl unload` the same file.

## Moving to a server later (e.g. Ubuntu)

Everything is in this folder. Stop the app, copy the folder (including `data/`) to the server, install Node 22.13+,
then run `HOST=0.0.0.0 PORT=4747 npm start` (or behind nginx/Caddy). There is **no login**: only expose it on a
network you trust, or put it behind a reverse proxy with authentication. A backup file from `data/backups/`
works as a database too: copy it to `data/pomodocise.db`.

## How it's built

- `server.js` starts the server. `src/server.js` is the HTTP server and JSON API (plain `node:http`, no framework).
- `src/store.js` is the SQLite layer (Node's built-in `node:sqlite`), with a numbered migration list for
  future schema changes. `src/defaults.js` holds the default settings and the starter exercises.
- `public/` is the front end: `index.html` + `app.js` (timer, sounds, journal) and `manage.html` + `manage.js`.
- The server only answers on localhost and refuses requests from other websites.

### API

| Method | Path | |
|---|---|---|
| GET | `/api/state` | settings, exercises, last 400 days of entries and focus sessions, saved timer |
| PUT | `/api/settings`, `/api/timer` | save settings / timer state |
| GET, POST | `/api/exercises` | list / add |
| PUT, DELETE | `/api/exercises/:id` | edit / delete |
| POST | `/api/exercises/restore-defaults` | add back missing starter exercises |
| GET | `/api/entries?from=&to=` | logged challenges (ms timestamps) |
| PUT, DELETE | `/api/entries/:id` | create or update / delete one |
| POST | `/api/focus` | record a finished focus session |
| GET | `/api/export.json`, `/api/export/entries.csv`, `/api/export/focus.csv` | exports |
| POST | `/api/import?mode=merge\|replace` | import a JSON export or proof-of-concept data |
| GET, POST | `/api/backups` | list / create backups; `GET /api/backups/:name` downloads one |

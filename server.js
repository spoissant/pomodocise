#!/usr/bin/env node
// Pomodocise: start the local server.  npm start  →  http://localhost:4747
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Pomodocise needs Node.js 22.13 or newer (you have ${process.versions.node}). Install the current LTS from https://nodejs.org or with "brew install node".`);
  process.exit(1);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(process.env.POMODOCISE_DATA || path.join(here, 'data'));
const PORT = Number(process.env.PORT) || 4747;
const HOST = process.env.HOST || '127.0.0.1';

const { createApp } = await import('./src/server.js');
const app = createApp({ dbFile: path.join(DATA, 'pomodocise.db'), backupDir: path.join(DATA, 'backups'), host: HOST });

app.server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is busy. Is Pomodocise already running? Or start it on another port: PORT=4848 npm start`);
  else console.error(e);
  process.exit(1);
});
app.server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' || HOST === '::' ? 'localhost' : HOST === '127.0.0.1' ? 'localhost' : HOST;
  console.log(`🍅 Pomodocise is running: http://${shown}:${PORT}`);
  console.log(`   Data: ${path.join(DATA, 'pomodocise.db')}   (Ctrl+C to stop)`);
});

const shutdown = () => { app.close().then(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

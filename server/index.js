import { createApp } from './app.js';

// GCP Cloud Run injects PORT=8080 by default
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';

const { app, dbManager } = createApp();

await dbManager.init();

const server = app.listen(PORT, HOST, () => {
  console.log(`[pocket-coach] Server listening on http://${HOST}:${PORT}`);
  console.log(`[pocket-coach] SQLite path: ${dbManager.dbPath}`);
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[pocket-coach] ${signal} received, flushing & closing SQLite cleanly...`);
  server.close(async () => {
    await dbManager.close();
    process.exit(0);
  });
  setTimeout(async () => {
    await dbManager.close();
    process.exit(0);
  }, 8000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

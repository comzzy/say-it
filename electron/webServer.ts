/**
 * Say It — standalone web entry for phone browsers.
 *
 *   npm run build && npm run start:web
 *
 * Loads PRESAGE_API_KEY from .env / the environment, stores sessions in
 * SAYIT_DATA_DIR (default ~/.say-it-data), and serves the built frontend plus
 * the /api + /ws bridge on PORT (default 3443) on all interfaces.
 *
 * HTTPS (needed for phone camera access outside localhost):
 *   SAYIT_HTTPS=1                         -> auto self-signed certificate (openssl)
 *   SAYIT_TLS_CERT=... SAYIT_TLS_KEY=...   -> your own certificate
 * or put the server behind an HTTPS tunnel (localtunnel / ngrok / Tailscale).
 *
 * Never logs the API key.
 */
import * as os from 'node:os';
import * as path from 'node:path';
import dotenv from 'dotenv';
import { WebBridgeServer } from './webBridge';
import { envApiKey, loadSdk } from './sdkRunner';

const projectRoot = path.resolve(__dirname, '..', '..');
dotenv.config({ path: path.join(projectRoot, '.env'), quiet: true });

function expandHome(p: string): string {
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}

async function main(): Promise<void> {
  const dataDir = path.resolve(expandHome(process.env.SAYIT_DATA_DIR || path.join(os.homedir(), '.say-it-data')));
  const port = Number(process.env.PORT || 3443);
  const https = process.env.SAYIT_HTTPS === '1' || process.env.SAYIT_HTTPS === 'true';
  const server = new WebBridgeServer({
    projectRoot,
    dataDir,
    envPath: path.join(projectRoot, '.env'),
    staticDir: path.join(projectRoot, 'dist'),
    port: Number.isFinite(port) ? port : 3443,
    host: process.env.HOST || '0.0.0.0',
    https,
    tlsCertPath: process.env.SAYIT_TLS_CERT || undefined,
    tlsKeyPath: process.env.SAYIT_TLS_KEY || undefined,
  });

  const addr = await server.start();
  console.log('');
  console.log('Say It — phone web mode');
  console.log(`  SmartSpectra SDK loaded: ${loadSdk() ? 'yes' : 'no'}`);
  console.log(`  Presage API key present: ${envApiKey() ? 'yes' : 'no'}`);
  console.log(`  Local data folder: ${dataDir}`);
  console.log('  Open on this computer:');
  console.log(`    ${addr.urls[0]}`);
  if (addr.urls.length > 1) {
    console.log('  Open on your phone (same Wi-Fi):');
    for (const u of addr.urls.slice(1)) console.log(`    ${u}`);
  }
  if (addr.protocol === 'http') {
    console.log('');
    console.log('  Note: phone browsers only allow camera access over HTTPS (or localhost).');
    console.log('  For the phone camera, restart with SAYIT_HTTPS=1 or use an HTTPS tunnel.');
  } else {
    console.log('');
    console.log('  HTTPS is on. With a self-signed certificate the phone shows a warning:');
    console.log('  choose to continue/visit anyway, then allow camera access.');
  }
  console.log('');

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`[say-it] ${signal} received, shutting down.`);
    try { await server.stop(); } catch { /* ignore */ }
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[say-it] web server failed to start:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});

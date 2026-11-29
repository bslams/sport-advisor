// Lightweight local API server for development so `npm run dev` shows REAL data.
// Serves the same endpoints as the Vercel functions:
//   GET /api/scan         → cached/live/mock payload
//   GET /api/cron/daily   → force a fresh fetch and email
//   POST /api/social/post → force a social post from refreshed data
//   GET /api/refresh      → alias to force a fresh fetch (no email)
// Vite proxies /api → http://localhost:3001 (see vite.config.ts).
import './loadEnv';
import { createServer } from 'node:http';
import {
  getPayload,
  refreshPayload,
  resetDailyRefreshStatus,
} from '../../server/lib/dataService.js';
import { sendDailyEmail } from '../../server/lib/email.js';
import { publishSocialMatches } from '../../server/lib/socialPublisher.js';
import { encodeScanPayload } from '../../shared/payloadCodec.js';

const PORT = Number(process.env.LOCAL_API_PORT) || 3001;

function json(res: import('node:http').ServerResponse, code: number, body: unknown) {
  const data = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(data);
}

const server = createServer(async (req, res) => {
  const url = (req.url || '').split('?')[0];
  try {
    if (url === '/api/scan') {
      const payload = await getPayload();
      console.log(
        `[local-api] /api/scan → source=${payload.source}, rows=${payload.rows.length}`,
      );
      return json(res, 200, encodeScanPayload(payload));
    }

    if (url === '/api/refresh' || url === '/api/cron/daily') {
      console.log('[local-api] refreshing payload (fetching latest)…');
      const payload = await refreshPayload(new Date());
      let email: unknown = { sent: false, reason: 'skipped-on-refresh' };
      if (url === '/api/cron/daily') {
        email = await sendDailyEmail(payload, new Date());
      }
      console.log(
        `[local-api] refreshed → source=${payload.source}, rows=${payload.rows.length}`,
      );
      return json(res, 200, {
        ok: true,
        source: payload.source,
        rows: payload.rows.length,
        generatedAt: payload.generatedAt,
        email,
      });
    }

    if (url === '/api/social/post' && req.method === 'POST') {
      const now = new Date();
      const payload = await refreshPayload(now);
      const social = await publishSocialMatches(payload, now, { force: true });
      return json(res, 200, {
        ok: true,
        source: payload.source,
        rows: payload.rows.length,
        generatedAt: payload.generatedAt,
        refreshStatus: payload.refreshStatus,
        social,
      });
    }

    if (url === '/api/reset-refresh' && req.method === 'POST') {
      const payload = await resetDailyRefreshStatus(new Date());
      return json(res, 200, {
        ok: true,
        rows: payload.rows.length,
        message: 'Daily refresh status reset; cached matches and history preserved.',
      });
    }

    return json(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error('[local-api] error', err);
    return json(res, 500, { error: String(err) });
  }
});

server.listen(PORT, () => {
  console.log(`\n[local-api] listening on http://localhost:${PORT}`);
  console.log('  • GET /api/scan          — view current data');
  console.log('  • GET /api/refresh       — fetch the latest data now');
  console.log('  • GET /api/cron/daily    — fetch latest + send email\n');
  console.log('  • POST /api/social/post  — force a social post\n');
  console.log('  • POST /api/reset-refresh — clear today’s completion status\n');
});

// Friendly handling when the port is already taken (a previous instance is
// still running) instead of crashing with an unhandled 'error' event.
server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `\n[local-api] Port ${PORT} is already in use — another API server is ` +
        `probably still running.\n` +
        `  • Reuse it: just open http://localhost:5173 (it already works), or\n` +
        `  • Free the port (PowerShell):\n` +
        `      Get-NetTCPConnection -LocalPort ${PORT} -State Listen | ` +
        `Select-Object -Expand OwningProcess | ForEach-Object { Stop-Process -Id $_ -Force }\n` +
        `  • Or run on another port:  $env:LOCAL_API_PORT=3002; npm run dev:api\n`,
    );
    process.exit(1);
  }
  throw err;
});

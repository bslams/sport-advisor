// Preview the current daily-email HTML using ONLY the latest stored payload —
// never triggers a live provider fetch (getPayload() only reads the cache;
// see server/lib/dataService.ts). Writes to email-preview.html at the repo root
// (gitignored) so you can open it in a browser to inspect the content.
//   npm run email:preview
import './loadEnv';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { getPayload } from '../../server/lib/dataService.js';
import { buildEmailHtml, buildEmailSubject } from '../../shared/emailContent.js';

async function main() {
  const now = new Date();
  const payload = await getPayload();
  console.log(
    `Using stored payload: source=${payload.source}, rows=${payload.rows.length}, generatedAt=${payload.generatedAt}`,
  );

  const subject = buildEmailSubject(payload, now);
  const html = buildEmailHtml(payload, now);

  const here = dirname(fileURLToPath(import.meta.url));
  const outPath = resolve(here, '../../email-preview.html');
  const wrapped = `<!doctype html><html><head><meta charset="utf-8"><title>${subject}</title></head><body>${html}</body></html>`;
  writeFileSync(outPath, wrapped, 'utf8');

  console.log('Subject:', subject);
  console.log('Wrote preview to:', outPath);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

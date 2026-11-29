// Manage the QStash schedules that trigger this repo's GitHub Actions workflows.
//
// QStash replaces GitHub's own `on: schedule` cron (which is often delayed by
// tens of minutes or silently skipped). On each tick QStash POSTs to GitHub's
// `workflow_dispatch` API, which starts the workflow exactly like clicking
// "Run workflow" in the Actions tab. The job itself still runs on a GitHub
// runner, so nothing about the 20-minute runs or actions/cache changes.
//
//   npm run qstash:sync               create/update every schedule below (idempotent)
//   npm run qstash:list               show the schedules stored in QStash
//   npm run qstash:delete             delete every schedule below
//   npm run qstash:trigger -- <id>    fire one schedule's request once, now
//
// Env (.env or process env):
//   QSTASH_TOKEN            required — Upstash console → QStash → QSTASH_TOKEN
//   QSTASH_URL              optional — region URL, default https://qstash.upstash.io
//   GITHUB_DISPATCH_TOKEN   required for sync/trigger — fine-grained PAT with
//                           "Actions: Read and write" on this repo
//                           (GITHUB_TOKEN / GH_TOKEN are accepted as fallbacks)
//   GITHUB_REPO             optional — owner/name, default bslams/sport-advisor
//   GITHUB_DISPATCH_REF     optional — branch to run on, default master
import './loadEnv';

type ScheduleDef = {
  /** Stable QStash schedule id; re-running sync updates it in place. */
  id: string;
  /** Workflow file name under .github/workflows/. */
  workflow: string;
  /** QStash cron. CRON_TZ keeps it pinned to Bangkok time. */
  cron: string;
  /** Optional workflow_dispatch inputs. */
  inputs?: Record<string, string>;
};

// Previously `cron: '0 20 * * *'` (20:00 UTC) in daily-email-sequential.yml.
const SCHEDULES: ScheduleDef[] = [
  {
    id: 'sport-advisor-daily-email',
    workflow: 'daily-email-sequential.yml',
    cron: 'CRON_TZ=Asia/Bangkok 30 5 * * *',
  },
];

// Region endpoints (https://upstash.com/docs/qstash/howto/multi-region). When
// QSTASH_URL is unset, the first one that knows this token's account is used.
const QSTASH_REGION_URLS = ['https://qstash.upstash.io', 'https://qstash-us-east-1.upstash.io'];
const QSTASH_URL_PINNED = Boolean(process.env.QSTASH_URL);
let QSTASH_URL = (process.env.QSTASH_URL || QSTASH_REGION_URLS[0]).replace(/\/+$/, '');
const QSTASH_TOKEN = process.env.QSTASH_TOKEN || '';
const GITHUB_TOKEN =
  process.env.GITHUB_DISPATCH_TOKEN || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
const GITHUB_REPO = process.env.GITHUB_REPO || 'bslams/sport-advisor';
const GITHUB_REF = process.env.GITHUB_DISPATCH_REF || 'master';

const GITHUB_HEADERS = {
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
};

function requireEnv(name: string, value: string) {
  if (!value) {
    console.error(`Missing ${name}. Add it to .env (see .env.example).`);
    process.exit(1);
  }
}

function dispatchUrl(def: ScheduleDef) {
  return `https://api.github.com/repos/${GITHUB_REPO}/actions/workflows/${def.workflow}/dispatches`;
}

function dispatchBody(def: ScheduleDef) {
  return JSON.stringify(def.inputs ? { ref: GITHUB_REF, inputs: def.inputs } : { ref: GITHUB_REF });
}

/** Headers QStash forwards to GitHub on every delivery. */
function forwardHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Upstash-Forward-Authorization': `Bearer ${GITHUB_TOKEN}`,
  };
  for (const [k, v] of Object.entries(GITHUB_HEADERS)) headers[`Upstash-Forward-${k}`] = v;
  return headers;
}

async function qstash(path: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(`${QSTASH_URL}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${QSTASH_TOKEN}`, ...(init.headers as Record<string, string>) },
  });
  const text = await res.text();
  if (!res.ok) {
    // Wrong region: retry once on the next region endpoint (unless QSTASH_URL is set).
    if (res.status === 404 && /not found in this region/i.test(text) && !QSTASH_URL_PINNED) {
      const next = QSTASH_REGION_URLS[QSTASH_REGION_URLS.indexOf(QSTASH_URL) + 1];
      if (next) {
        QSTASH_URL = next;
        console.log(`[qstash] account is in another region; using ${next} (set QSTASH_URL to skip this)`);
        return qstash(path, init);
      }
    }
    throw new Error(`QStash ${init.method || 'GET'} ${path} → ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

/** Fail fast (before storing anything in QStash) if the token can't see the workflow. */
async function verifyGithubAccess(def: ScheduleDef) {
  const url = `https://api.github.com/repos/${GITHUB_REPO}/actions/workflows/${def.workflow}`;
  const res = await fetch(url, {
    headers: { ...GITHUB_HEADERS, Authorization: `Bearer ${GITHUB_TOKEN}`, 'User-Agent': 'sport-advisor-qstash' },
  });
  if (!res.ok) {
    throw new Error(
      `GitHub token cannot read ${GITHUB_REPO}/${def.workflow} (${res.status}). ` +
        'Use a fine-grained PAT scoped to this repo with "Actions: Read and write".',
    );
  }
  const wf = (await res.json()) as { state?: string; name?: string };
  if (wf.state && wf.state !== 'active') {
    throw new Error(`Workflow "${wf.name}" is ${wf.state}; enable it in the Actions tab first.`);
  }
}

async function sync() {
  requireEnv('QSTASH_TOKEN', QSTASH_TOKEN);
  requireEnv('GITHUB_DISPATCH_TOKEN', GITHUB_TOKEN);
  for (const def of SCHEDULES) {
    await verifyGithubAccess(def);
    const result = await qstash(`/v2/schedules/${dispatchUrl(def)}`, {
      method: 'POST',
      headers: {
        ...forwardHeaders(),
        'Upstash-Schedule-Id': def.id,
        'Upstash-Cron': def.cron,
        'Upstash-Method': 'POST',
        // A duplicate dispatch is harmless (shared concurrency group; the job
        // skips completed leagues and never resends the email), so retry freely.
        'Upstash-Retries': '3',
      },
      body: dispatchBody(def),
    });
    console.log(`[sync] ${def.id}: "${def.cron}" → ${def.workflow}@${GITHUB_REF} (${result?.scheduleId ?? 'ok'})`);
  }
}

async function list() {
  requireEnv('QSTASH_TOKEN', QSTASH_TOKEN);
  const schedules = (await qstash('/v2/schedules')) as Array<{
    scheduleId: string;
    cron: string;
    destination: string;
    isPaused?: boolean;
    lastScheduleTime?: number;
    nextScheduleTime?: number;
  }>;
  if (!schedules?.length) return console.log('No QStash schedules.');
  for (const s of schedules) {
    const fmt = (ms?: number) => (ms ? new Date(ms).toISOString() : '-');
    console.log(
      `${s.scheduleId}${s.isPaused ? ' (paused)' : ''}\n` +
        `  cron: ${s.cron}\n  dest: ${s.destination}\n` +
        `  last: ${fmt(s.lastScheduleTime)}  next: ${fmt(s.nextScheduleTime)}`,
    );
  }
}

async function remove() {
  requireEnv('QSTASH_TOKEN', QSTASH_TOKEN);
  for (const def of SCHEDULES) {
    try {
      await qstash(`/v2/schedules/${def.id}`, { method: 'DELETE' });
      console.log(`[delete] ${def.id}`);
    } catch (err) {
      console.warn(`[delete] ${def.id}: ${(err as Error).message}`);
    }
  }
}

/** Publish one immediate message with the same request a schedule sends. */
async function trigger(id?: string) {
  requireEnv('QSTASH_TOKEN', QSTASH_TOKEN);
  requireEnv('GITHUB_DISPATCH_TOKEN', GITHUB_TOKEN);
  const def = SCHEDULES.find((s) => s.id === id) ?? (id ? undefined : SCHEDULES[0]);
  if (!def) {
    console.error(`Unknown schedule "${id}". Known: ${SCHEDULES.map((s) => s.id).join(', ')}`);
    process.exit(1);
  }
  await verifyGithubAccess(def);
  const result = await qstash(`/v2/publish/${dispatchUrl(def)}`, {
    method: 'POST',
    headers: { ...forwardHeaders(), 'Upstash-Method': 'POST', 'Upstash-Retries': '3' },
    body: dispatchBody(def),
  });
  console.log(`[trigger] ${def.id} → ${def.workflow}@${GITHUB_REF} (message ${result?.messageId ?? 'ok'})`);
  console.log(`Check https://github.com/${GITHUB_REPO}/actions in a few seconds.`);
}

const [cmd, arg] = process.argv.slice(2);
const commands: Record<string, () => Promise<void>> = {
  sync,
  list,
  delete: remove,
  trigger: () => trigger(arg),
};

const run = commands[cmd ?? ''];
if (!run) {
  console.error('Usage: tsx api/_local/qstashSchedules.ts <sync|list|delete|trigger [id]>');
  process.exit(1);
}
run().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

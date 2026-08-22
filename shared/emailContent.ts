import { METRIC_KEYS, METRIC_LABELS, ScanPayload, TeamStatRow } from './types';

const THRESHOLD = 90;

/**
 * Match window for the email: from the exact trigger time (`now`) until the end
 * of tomorrow. Only fixtures kicking off between now and 23:59 tomorrow count.
 */
function inWindow(iso: string, now: Date): boolean {
  const d = new Date(iso);
  const endOfTomorrow = new Date(now);
  endOfTomorrow.setHours(0, 0, 0, 0);
  endOfTomorrow.setDate(endOfTomorrow.getDate() + 2); // start of day-after-tomorrow
  return d >= now && d < endOfTomorrow;
}

/** Rows whose next fixture is inside the window (from now → end of tomorrow). */
function rowsInWindow(payload: ScanPayload, now: Date): TeamStatRow[] {
  return payload.rows.filter((r) => r.nextFixture && inWindow(r.nextFixture.date, now));
}

/** Distinct matches that qualify on ANY metric (last-10) — used for the count. */
export function selectHighlights(payload: ScanPayload, now: Date = new Date()): TeamStatRow[] {
  return rowsInWindow(payload, now).filter((r) =>
    METRIC_KEYS.some((k) => {
      const p = r.lastN[k].percent;
      return p !== null && p >= THRESHOLD;
    }),
  );
}

/** Latest-5 circles: oldest → left, newest → right (same logic as the web UI). */
function renderCircles(latest5: (boolean | null)[]): string {
  const ordered = [...latest5].reverse();
  const dots = ordered
    .map((v) => {
      const color = v === null ? '#cbd5e1' : v ? '#16a34a' : '#dc2626';
      return `<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${color};margin-right:2px;vertical-align:middle"></span>`;
    })
    .join('');
  return dots || '<span style="color:#9ca3af">—</span>';
}

function fixtureLabel(row: TeamStatRow): string {
  const f = row.nextFixture!;
  const when = new Date(f.date).toLocaleString('en-GB', {
    timeZone: 'Asia/Bangkok',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${f.home ? 'vs' : '@'} ${f.opponent} · ${when}`;
}

/**
 * Builds the topic-grouped body for one scope. For each metric (topic) it lists
 * the qualifying matches (≥90%, only when that metric has data). Topics with no
 * data / no qualifying matches are omitted entirely.
 */
function topicGroups(rows: TeamStatRow[], scope: 'lastN' | 'season'): string {
  let html = '';

  for (const k of METRIC_KEYS) {
    const qualifying = rows.filter((r) => {
      const s = r[scope][k];
      return s.percent !== null && s.percent >= THRESHOLD;
    });
    if (qualifying.length === 0) continue; // skip topics with no data / no hits

    const rowsHtml = qualifying
      .map((r) => {
        const s = r[scope][k];
        const sample =
          scope === 'season'
            ? ` <span style="color:#9ca3af;font-weight:400">(${r.seasonMatchesPlayed} matches)</span>`
            : '';
        return `
          <tr style="border-bottom:1px solid #eef2f7">
            <td style="padding:6px 10px;font-weight:600">${r.teamName}</td>
            <td style="padding:6px 10px;color:#6b7280">${r.leagueName}</td>
            <td style="padding:6px 10px;color:#6b7280">${fixtureLabel(r)}</td>
            <td style="padding:6px 10px;color:#16a34a;font-weight:700;text-align:right">${s.percent}%${sample}</td>
            <td style="padding:6px 10px;white-space:nowrap">${renderCircles(s.latest5)}</td>
          </tr>`;
      })
      .join('');

    html += `
      <h3 style="font-size:14px;margin:18px 0 6px;color:#111">${METRIC_LABELS[k]}</h3>
      <table style="border-collapse:collapse;width:100%;font-size:13px">
        <thead>
          <tr style="text-align:left;color:#6b7280">
            <th style="padding:4px 10px">Team</th>
            <th style="padding:4px 10px">League</th>
            <th style="padding:4px 10px">Next match</th>
            <th style="padding:4px 10px;text-align:right">Hit&nbsp;%</th>
            <th style="padding:4px 10px">Last 5</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>`;
  }

  return html || '<p style="color:#9ca3af">No qualifying matches.</p>';
}

/** Build the full HTML email body: two scope sections, each grouped by topic. */
export function buildEmailHtml(payload: ScanPayload, now: Date = new Date()): string {
  const rows = rowsInWindow(payload, now);
  const count = selectHighlights(payload, now).length;
  const dateStr = now.toLocaleDateString('en-GB', {
    timeZone: 'Asia/Bangkok',
    dateStyle: 'full',
  });

  return `
  <div style="font-family:Arial,Helvetica,sans-serif;color:#111;max-width:760px;margin:0 auto">
    <h1 style="font-size:20px">⚽ Sport Advisor — Daily Highlights</h1>
    <p style="color:#6b7280;margin:0">
      ${dateStr} · Matches from now until end of tomorrow · ${count} highlighted (≥ ${THRESHOLD}%)
    </p>

    <h2 style="font-size:16px;margin:24px 0 4px">1) Statistics — latest 10 matches</h2>
    ${topicGroups(rows, 'lastN')}

    <h2 style="font-size:16px;margin:28px 0 4px">2) Statistics — since current season started</h2>
    ${topicGroups(rows, 'season')}

    <p style="color:#9ca3af;font-size:12px;margin-top:24px">
      Grouped by topic; topics with no data are omitted. Circles = latest 5 matches
      (oldest left → newest right): green = qualify, red = not, grey = no data.
      Source: ${payload.source}. Generated ${new Date(payload.generatedAt).toISOString()}.
    </p>
  </div>`;
}

export function buildEmailSubject(payload: ScanPayload, now: Date = new Date()): string {
  const n = selectHighlights(payload, now).length;
  const dateStr = now.toLocaleDateString('en-GB', { timeZone: 'Asia/Bangkok' });
  return `⚽ Sport Advisor — ${n} highlight${n === 1 ? '' : 's'} for ${dateStr}`;
}


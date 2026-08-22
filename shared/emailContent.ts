import { MetricKey, ScanPayload, TeamStatRow } from './types';
import { METRIC_LABELS } from './types';

// Metrics that drive the email highlight per the requirement:
// handicap full-time, (handicap first-half → no data on free tier), total over, corner-kick.
const EMAIL_METRICS: MetricKey[] = ['handicapWin', 'over25', 'cornerWin'];

const EMAIL_THRESHOLD = 90;

function isTodayOrTomorrow(iso: string, now: Date): boolean {
  const d = new Date(iso);
  const startToday = new Date(now);
  startToday.setHours(0, 0, 0, 0);
  const endTomorrow = new Date(startToday);
  endTomorrow.setDate(endTomorrow.getDate() + 2); // today + tomorrow window
  return d >= startToday && d < endTomorrow;
}

/** Rows whose match is today/tomorrow and that hit >= 90% on any email metric. */
export function selectHighlights(payload: ScanPayload, now: Date = new Date()): TeamStatRow[] {
  return payload.rows.filter((row) => {
    if (!row.nextFixture || !isTodayOrTomorrow(row.nextFixture.date, now)) return false;
    return EMAIL_METRICS.some((k) => {
      const s = row.lastN[k];
      return s.percent !== null && s.percent >= EMAIL_THRESHOLD;
    });
  });
}

function fmt(pct: number | null): string {
  return pct === null ? 'no data' : `${pct}%`;
}

function metricCells(row: TeamStatRow, scope: 'lastN' | 'season'): string {
  return EMAIL_METRICS.map((k) => {
    const s = row[scope][k];
    const strong = s.percent !== null && s.percent >= EMAIL_THRESHOLD;
    const color = strong ? '#16a34a' : '#374151';
    return `<td style="padding:6px 10px;color:${color};font-weight:${
      strong ? 700 : 400
    }">${METRIC_LABELS[k]}: ${fmt(s.percent)}</td>`;
  }).join('');
}

function section(title: string, rows: TeamStatRow[], scope: 'lastN' | 'season'): string {
  const body = rows
    .map((row) => {
      const f = row.nextFixture!;
      const when = new Date(f.date).toLocaleString('en-GB', {
        timeZone: 'Asia/Bangkok',
        dateStyle: 'medium',
        timeStyle: 'short',
      });
      const sample =
        scope === 'season' ? ` (${row.seasonMatchesPlayed} matches this season)` : '';
      return `
        <tr style="border-bottom:1px solid #e5e7eb">
          <td style="padding:6px 10px;font-weight:600">${row.teamName}</td>
          <td style="padding:6px 10px;color:#6b7280">${row.leagueName}</td>
          <td style="padding:6px 10px;color:#6b7280">${f.home ? 'vs' : '@'} ${f.opponent}<br/>${when}${sample}</td>
          ${metricCells(row, scope)}
        </tr>`;
    })
    .join('');

  return `
    <h2 style="font-size:16px;margin:24px 0 8px">${title}</h2>
    <table style="border-collapse:collapse;width:100%;font-size:13px">
      <tbody>${body || '<tr><td style="padding:8px;color:#9ca3af">No qualifying matches.</td></tr>'}</tbody>
    </table>`;
}

/** Build the full HTML email body with the two requested sections. */
export function buildEmailHtml(payload: ScanPayload, now: Date = new Date()): string {
  const highlights = selectHighlights(payload, now);
  const dateStr = now.toLocaleDateString('en-GB', {
    timeZone: 'Asia/Bangkok',
    dateStyle: 'full',
  });

  return `
  <div style="font-family:Arial,Helvetica,sans-serif;color:#111;max-width:720px;margin:0 auto">
    <h1 style="font-size:20px">⚽ Sport Advisor — Daily Highlights</h1>
    <p style="color:#6b7280;margin:0">${dateStr} · Matches starting today &amp; tomorrow · ${highlights.length} highlighted</p>
    ${section('1) Statistics — latest 10 matches', highlights, 'lastN')}
    ${section('2) Statistics — since current season started', highlights, 'season')}
    <p style="color:#9ca3af;font-size:12px;margin-top:24px">
      Highlight rule: win-rate ≥ ${EMAIL_THRESHOLD}% on handicap full-time, total over, or corner-kick.
      Source: ${payload.source}. Generated ${new Date(payload.generatedAt).toISOString()}.
    </p>
  </div>`;
}

export function buildEmailSubject(payload: ScanPayload, now: Date = new Date()): string {
  const n = selectHighlights(payload, now).length;
  const dateStr = now.toLocaleDateString('en-GB', { timeZone: 'Asia/Bangkok' });
  return `⚽ Sport Advisor — ${n} highlight${n === 1 ? '' : 's'} for ${dateStr}`;
}


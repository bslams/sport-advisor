import {
  formatRound,
  formatTeamWithRank,
  matchBelongsToLeaguePhase,
} from './leagues.js';
import { METRIC_KEYS, METRIC_LABELS, ScanPayload, TeamStatRow } from './types.js';
import { getMetricStat } from './stats.js';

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
      const p = getMetricStat(r.lastN, k).percent;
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

/** Metrics (with their stat) that qualify (≥90%) for one row in the given scope. */
function qualifyingMetrics(
  row: TeamStatRow,
  scope: 'lastN' | 'season',
): { key: (typeof METRIC_KEYS)[number]; percent: number; sampleSize: number }[] {
  return METRIC_KEYS.filter((k) => {
    const p = getMetricStat(row[scope], k).percent;
    return p !== null && p >= THRESHOLD;
  }).map((k) => {
    const stat = getMetricStat(row[scope], k);
    return {
      key: k,
      percent: stat.percent as number,
      sampleSize: stat.sampleSize,
    };
  });
}

/**
 * Rows that qualify on 2+ metrics at once in the given scope — i.e. their
 * result "overlaps" across multiple topic groups above, which is a stronger
 * recommendation signal than qualifying on a single metric. Sorted by fixture
 * date/time ascending (nearest match first, farthest last) — same ordering
 * convention as the per-topic tables.
 */
function overlapRows(
  rows: TeamStatRow[],
  scope: 'lastN' | 'season',
): { row: TeamStatRow; metrics: ReturnType<typeof qualifyingMetrics> }[] {
  return rows
    .map((row) => ({ row, metrics: qualifyingMetrics(row, scope) }))
    .filter((r) => r.metrics.length >= 2)
    .sort(
      (a, b) =>
        new Date(a.row.nextFixture!.date).getTime() -
        new Date(b.row.nextFixture!.date).getTime(),
    );
}

/** Small pill badges for each overlapping metric, e.g. "BTTS = Yes 92%". */
function renderMetricBadges(metrics: ReturnType<typeof qualifyingMetrics>): string {
  return metrics
    .map(
      (m) =>
        `<span style="display:inline-block;background:#fef3c7;color:#92400e;border:1px solid #fde68a;border-radius:999px;padding:2px 8px;margin:2px 4px 2px 0;font-size:11px;font-weight:600;white-space:nowrap">${METRIC_LABELS[m.key]} · ${m.percent}%</span>`,
    )
    .join('');
}

/**
 * Highlighted "overlap" section for a scope: matches whose stats qualify on
 * 2+ metric conditions at once. Rendered before the per-topic tables since
 * it's the strongest recommendation signal. Returns '' when there are none.
 */
function overlapSection(rows: TeamStatRow[], scope: 'lastN' | 'season'): string {
  const overlaps = overlapRows(rows, scope);
  if (overlaps.length === 0) return '';

  const rowsHtml = overlaps
    .map(({ row, metrics }, i) => {
      const bg = i % 2 === 0 ? '#fffbeb' : '#fef9e7';
      return `
        <tr style="background:${bg};border-bottom:1px solid #fde68a">
          <td style="padding:8px 10px;font-weight:600">${teamCell(row)}</td>
          <td style="padding:8px 10px;color:#6b7280">${fixtureLabel(row)}</td>
          <td style="padding:8px 10px">${renderMetricBadges(metrics)}</td>
        </tr>`;
    })
    .join('');

  return `
    <div style="margin:0 0 20px;padding:12px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px">
      <h3 style="font-size:14px;margin:0 0 8px;color:#92400e;border-left:4px solid #f59e0b;padding-left:8px">
        🔥 Recommended — multiple conditions met
      </h3>
      <table style="border-collapse:collapse;width:100%;font-size:13px;border:1px solid #fde68a;border-radius:6px;overflow:hidden">
        <thead>
          <tr style="text-align:left;color:#92400e;background:#fef3c7">
            <th style="padding:6px 10px;border-bottom:2px solid #fde68a">Team</th>
            <th style="padding:6px 10px;border-bottom:2px solid #fde68a">Next match</th>
            <th style="padding:6px 10px;border-bottom:2px solid #fde68a">Conditions matched</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>`;
}

/**
 * Head-to-head section: fixtures in the window where BOTH opposing teams
 * independently qualify on the same metric(s). This mirrors the web UI's
 * "Matches where two opposing teams share a recommendation" box.
 */
function headToHeadSection(rows: TeamStatRow[]): string {
  // group rows by fixtureId
  const byFixture = new Map<number, TeamStatRow[]>();
  for (const r of rows) {
    const fid = r.nextFixture?.fixtureId;
    if (fid === undefined) continue;
    const list = byFixture.get(fid) ?? [];
    list.push(r);
    byFixture.set(fid, list);
  }

  const pairs: { a: TeamStatRow; b: TeamStatRow; matched: string[] }[] = [];
  for (const [, list] of byFixture) {
    if (list.length !== 2) continue;
    const [a, b] = list;
    const qa = qualifyingMetrics(a, 'lastN').map((m) => m.key);
    const qb = qualifyingMetrics(b, 'lastN').map((m) => m.key);
    const matchedKeys = METRIC_KEYS.filter((k) => qa.includes(k) && qb.includes(k));
    if (matchedKeys.length === 0) continue;
    pairs.push({ a, b, matched: matchedKeys.map((k) => METRIC_LABELS[k]) });
  }

  pairs.sort(
    (x, y) =>
      new Date(x.a.nextFixture!.date).getTime() -
      new Date(y.a.nextFixture!.date).getTime(),
  );

  if (pairs.length === 0) return '';

  const rowsHtml = pairs
      .map((p, i) => {
      const bg = i % 2 === 0 ? '#ffffff' : '#f8fafc';
      // combine match logs from either team and dedupe by fixtureId
      const combined = [...(p.a.matchLog ?? []), ...(p.b.matchLog ?? [])];
      const byId = new Map<number, typeof combined[0]>();
      for (const m of combined) byId.set(m.fixtureId, m);
      const phase = p.a.nextFixture?.phase ?? 'main';
      const mutual = Array.from(byId.values()).filter(
        (m) =>
          matchBelongsToLeaguePhase(p.a.leagueId, phase, m.phase) &&
          ((m.homeTeam === p.a.teamName && m.awayTeam === p.b.teamName) ||
            (m.homeTeam === p.b.teamName && m.awayTeam === p.a.teamName)),
      );
      const h2h = mutual
        .sort((x, y) => y.date.localeCompare(x.date))
        .slice(0, 5)
        .map((m) => {
          const when = new Date(m.date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
          return `${when} — ${m.homeTeam} ${m.homeGoals}:${m.awayGoals} ${m.awayTeam}`;
        });
      const h2hHtml = h2h.length > 0 ? h2h.map((s) => `<div style="font-size:12px;color:#6b7280">${s}</div>`).join('') : '<span style="color:#9ca3af">—</span>';

      return `
        <tr style="background:${bg};border-bottom:1px solid #e5e7eb">
          <td style="padding:8px 10px;font-weight:600">${teamCell(p.a)}</td>
          <td style="padding:8px 10px;color:#6b7280">${fixtureLabel(p.a)}</td>
          <td style="padding:8px 10px">${p.matched
            .map((m) => `<span style="display:inline-block;background:#ecfeff;color:#064e3b;border:1px solid #bbf7d0;border-radius:999px;padding:2px 8px;margin:2px 4px 2px 0;font-size:11px;font-weight:600;white-space:nowrap">${m}</span>`)
            .join('')}</td>
          <td style="padding:8px 10px;white-space:nowrap">${h2hHtml}</td>
        </tr>`;
    })
    .join('');

  return `
    <div style="margin:0 0 20px;padding:12px;background:#ecfeff;border:1px solid #bbf7d0;border-radius:8px">
      <h3 style="font-size:14px;margin:0 0 8px;color:#065f46;border-left:4px solid #10b981;padding-left:8px">
        🤝 Matches where two opposing teams share a recommendation
      </h3>
      <table style="border-collapse:collapse;width:100%;font-size:13px;border:1px solid #d1fae5;border-radius:6px;overflow:hidden">
        <thead>
            <tr style="text-align:left;color:#065f46;background:#ecfeff">
            <th style="padding:6px 10px;border-bottom:2px solid #d1fae5">Team</th>
            <th style="padding:6px 10px;border-bottom:2px solid #d1fae5">Next match</th>
            <th style="padding:6px 10px;border-bottom:2px solid #d1fae5">Conditions matched</th>
            <th style="padding:6px 10px;border-bottom:2px solid #d1fae5">Head-to-head results</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>`;
}

/** Team cell: team name, with the league shown below it on its own line. */
function teamCell(row: TeamStatRow): string {
  return `${formatTeamWithRank(row.teamName, row.teamRank)}<br /><span style="color:#9ca3af;font-weight:400;font-size:11px">(${row.leagueName})</span>`;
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
  const venue = f.home ? '(Home)' : '(Away)';
  const round = formatRound(f.round);
  const roundHtml = round
    ? `<br /><span style="color:#9ca3af">round: ${round}</span>`
    : '';
  return `vs ${formatTeamWithRank(f.opponent, f.opponentRank)} ${venue} · ${when}${roundHtml}`;
}

/**
 * Builds the topic-grouped body for one scope. For each metric (topic) it lists
 * the qualifying matches (≥90%, only when that metric has data). Topics with no
 * data / no qualifying matches are omitted entirely. The match count is always
 * shown alongside the percent so a thin sample (e.g. early season, or leagues
 * with sparser source data like MLS on TheSportsDB's free tier) is visible
 * without hiding the result outright.
 */
function topicGroups(rows: TeamStatRow[], scope: 'lastN' | 'season'): string {
  let html = '';

  for (const k of METRIC_KEYS) {
    const qualifying = rows
      .filter((r) => {
        const s = getMetricStat(r[scope], k);
        return s.percent !== null && s.percent >= THRESHOLD;
      })
      // Sort by fixture date/time ascending: nearest match first, farthest last.
      .sort(
        (a, b) =>
          new Date(a.nextFixture!.date).getTime() - new Date(b.nextFixture!.date).getTime(),
      );
    if (qualifying.length === 0) continue; // skip topics with no data / no hits

    const rowsHtml = qualifying
      .map((r, i) => {
        const s = getMetricStat(r[scope], k);
        const sample =
          scope === 'season'
            ? ` <span style="color:#9ca3af;font-weight:400">(${r.seasonMatchesPlayed} matches)</span>`
            : ` <span style="color:#9ca3af;font-weight:400">(${s.sampleSize} matches)</span>`;
        const bg = i % 2 === 0 ? '#ffffff' : '#f8fafc';
        return `
          <tr style="background:${bg};border-bottom:1px solid #e5e7eb">
            <td style="padding:8px 10px;font-weight:600">${teamCell(r)}</td>
            <td style="padding:8px 10px;color:#6b7280">${fixtureLabel(r)}</td>
            <td style="padding:8px 10px;color:#16a34a;font-weight:700;text-align:right">${s.percent}%${sample}</td>
            <td style="padding:8px 10px;white-space:nowrap">${renderCircles(s.latest5)}</td>
          </tr>`;
      })
      .join('');

    html += `
      <div style="margin:20px 0">
        <h3 style="font-size:14px;margin:0 0 8px;color:#111;border-left:4px solid #16a34a;padding-left:8px">${METRIC_LABELS[k]}</h3>
        <table style="border-collapse:collapse;width:100%;font-size:13px;border:1px solid #e5e7eb;border-radius:6px;overflow:hidden">
          <thead>
            <tr style="text-align:left;color:#6b7280;background:#f1f5f9">
              <th style="padding:6px 10px;border-bottom:2px solid #e5e7eb">Team</th>
              <th style="padding:6px 10px;border-bottom:2px solid #e5e7eb">Next match</th>
              <th style="padding:6px 10px;border-bottom:2px solid #e5e7eb;text-align:right">Hit&nbsp;%</th>
              <th style="padding:6px 10px;border-bottom:2px solid #e5e7eb">Last 5</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
      <hr style="border:none;border-top:1px solid #e5e7eb;margin:16px 0" />`;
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
    <p style="color:#6b7280;margin:0">
      ${dateStr} · Matches from now until end of tomorrow · ${count} highlighted (≥ ${THRESHOLD}%)
    </p>

    <div style="margin-top:24px;padding:16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px">
      <h2 style="font-size:16px;margin:0 0 4px;color:#0f172a">1) Statistics — latest 10 matches</h2>
      ${headToHeadSection(rows)}
      ${overlapSection(rows, 'lastN')}
      ${topicGroups(rows, 'lastN')}
    </div>

    <div style="height:2px;background:#0f172a;margin:32px 0;opacity:0.08"></div>

    <div style="margin-top:8px;padding:16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px">
      <h2 style="font-size:16px;margin:0 0 4px;color:#0f172a">2) Statistics — since current season started</h2>
      ${overlapSection(rows, 'season')}
      ${topicGroups(rows, 'season')}
    </div>

    <p style="color:#9ca3af;font-size:12px;margin-top:24px">
      Grouped by topic; topics with no data are omitted. The 🔥 section highlights
      matches whose result overlaps 2+ topic groups at once. Circles = latest 5
      matches (oldest left → newest right): green = qualify, red = not, grey = no
      data. Source: ${payload.source}. Generated ${new Date(payload.generatedAt).toISOString()}.
    </p>
  </div>`;
}

export function buildEmailSubject(payload: ScanPayload, now: Date = new Date()): string {
  const n = selectHighlights(payload, now).length;
  const dateStr = now.toLocaleDateString('en-GB', { timeZone: 'Asia/Bangkok' });
  return `⚽ Sport Advisor — ${n} highlight${n === 1 ? '' : 's'} for ${dateStr}`;
}

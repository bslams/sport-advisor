import { Resvg } from '@resvg/resvg-js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ScanPayload, TeamStatRow, MetricKey } from '../../shared/types.js';
import {
  DEFAULT_CRITERIA,
  aggregateMetric,
  getCriteriaMetricStat,
  metricQualifies,
} from '../../shared/stats.js';
import {
  COMBINED_METRIC_LABELS,
  HEAD_TO_HEAD_DIRECTIONAL_PAIRS,
  METRIC_LABELS,
  type CombinedMetricKey,
} from '../../shared/types.js';
import { LEAGUES } from '../../shared/leagues.js';
import { sendSocialFailureEmail } from './email.js';
import { getTikTokAccessToken } from './tiktokAuth.js';
import { markSocialPosted } from './socialPostStatus.js';
import { isXConfigured, publishToX } from './xPublisher.js';
import { isThreadsConfigured, publishToThreads } from './threadsPublisher.js';
import { isInstagramConfigured, publishToInstagram } from './instagramPublisher.js';

const TIME_ZONE = 'Asia/Bangkok';

interface SocialMatch {
  fixtureId: number;
  date: string;
  leagueId: number;
  league: string;
  home: string;
  away: string;
  conditions: string[];
}

interface GeneratedImage {
  data?: Buffer;
  contentType?: string;
}

const MAX_READABLE_CANVAS_HEIGHT = 1600;
const TOP_SOCIAL_LEAGUE_ORDER = [
  39, 140, 135, 78, 61, 2, 253, 262, 71, 307, 88, 94, 203, 40, 179, 98, 292,
  128, 144, 207, 197, 169, 188, 296, 103, 113, 244, 45, 48, 3, 848, 17, 772,
];

function bangkokParts(date: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  return Object.fromEntries(
    parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]),
  ) as Record<string, string>;
}

function bangkokDate(date: Date): string {
  const parts = bangkokParts(date);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fitText(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}

function formatBangkokKickoff(date: string): string {
  return new Date(date).toLocaleString('en-GB', {
    timeZone: TIME_ZONE,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function hashtagPart(value: string): string {
  const normalized = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  if (normalized.includes('Lens')) return 'Lens';
  if (normalized.includes('Espanyol')) return 'Espanyol';
  return normalized
    .filter(
      (part) =>
        !['fc', 'cf', 'ac', 'as', 'us', 'rcd', 'rc', 'sc', 'club', 'de'].includes(
          part.toLowerCase(),
        ),
    )
    .join('');
}

function conditionHashtags(matches: SocialMatch[]): string[] {
  const tags = new Set<string>([
    'Football',
    'Soccer',
    'วิเคราะห์บอล',
    'ฟุตบอล',
    'สถิติบอล',
    'Matchday',
    'GlobalFootball',
    'StatisticInsights',
    'UpcomingMatches',
    'Prediction',
  ]);
  for (const league of LEAGUES) {
    const hashtag = hashtagPart(league.name);
    if (hashtag) tags.add(hashtag);
  }
  for (const match of matches) {
    const home = hashtagPart(match.home);
    const away = hashtagPart(match.away);
    if (home) tags.add(home);
    if (away) tags.add(away);
    for (const condition of match.conditions) {
      if (condition.includes('Score in full-time')) tags.add('FullTimeScore');
      if (condition.includes('clean sheet')) tags.add('CleanSheet');
      if (condition.includes('BTTS = Yes')) tags.add('BTTS');
    }
  }
  return [...tags];
}

function buildSocialCaption(matches: SocialMatch[]): string {
  const lines: string[] = [];
  let currentLeague = '';
  lines.push(
    '🔥 Matchday Insights',
    '📊 Data-driven football signals for the upcoming fixtures',
    '--------------------------------------------',
    '',
  );
  matches.forEach((match, matchIndex) => {
    if (match.league !== currentLeague) {
      if (lines.length > 0) lines.push('');
      lines.push(`🏆🏆🏆 ${match.league} 🏆🏆🏆`);
      lines.push('');
      currentLeague = match.league;
    }
    const shared = match.conditions
      .filter((condition) => condition.endsWith(' (both team)'))
      .map((condition) => condition.replace(/ \(both team\)$/, ''));
    const home = match.conditions
      .filter((condition) => condition.endsWith(' (home)'))
      .map((condition) => condition.replace(/ \(home\)$/, ''));
    const away = match.conditions
      .filter((condition) => condition.endsWith(' (away)'))
      .map((condition) => condition.replace(/ \(away\)$/, ''));
    const addConditionSection = (title: string, conditions: string[]) => {
      if (conditions.length === 0) return;
      lines.push(`${title}:`);
      for (const condition of conditions) {
        lines.push(`     - ${condition}`);
      }
      lines.push('');
    };

    lines.push(
      `⚽⚽⚽ ${match.home} vs ${match.away} ⚽⚽⚽`,
      '',
    );
    addConditionSection('🤝 Shared', shared);
    addConditionSection(`🏠 ${match.home}`, home);
    addConditionSection(`✈️ ${match.away}`, away);
    if (matchIndex < matches.length - 1) {
      lines.push('--------------------------------------------', '');
    }
  });
  lines.push(
    '🌍 Stay tuned for more global football insights!',
    '⚠️ Statistics are for analysis only and are not guaranteed outcomes.',
    '',
    `#FootballStats ${conditionHashtags(matches)
      .map((tag) => `#${tag}`)
      .join(' ')}`,
  );
  return lines.join('\n').trim();
}

// Short caption for platforms with small text limits (X: 280, Threads: 500).
// Adds matches one by one while the text still fits.
function buildShortCaption(
  matches: SocialMatch[],
  maxLength: number,
  hashtags: string[],
): string {
  const head = ['🔥 Matchday Insights', '📊 Football stats for upcoming fixtures', ''];
  const tail = ['', hashtags.map((tag) => `#${tag}`).join(' ')];
  const body: string[] = [];
  for (const match of matches) {
    const line = `⚽ ${match.home} vs ${match.away}`;
    const candidate = [...head, ...body, line, ...tail].join('\n');
    // String length counts emoji as 2, which matches X's weighting.
    if (candidate.length > maxLength) break;
    body.push(line);
  }
  return [...head, ...body, ...tail].join('\n').trim().slice(0, maxLength);
}

function wrappedLineCount(value: string, maxChars: number): number {
  const words = value
    .split(/\s+/)
    .flatMap((word) =>
      word.length > maxChars
        ? word.match(new RegExp(`.{1,${maxChars}}`, 'g')) ?? [word]
        : [word],
    );
  let count = 0;
  let line = '';
  for (const word of words) {
    if (!line) line = word;
    else if (`${line} ${word}`.length <= maxChars) line += ` ${word}`;
    else {
      count += 1;
      line = word;
    }
  }
  return count + (line ? 1 : 0);
}

function estimatedGraphicHeight(matches: SocialMatch[]): number {
  let height = 235;
  let previousLeague = '';
  for (const match of matches) {
    if (match.league !== previousLeague) {
      height += 42;
      previousLeague = match.league;
    }
    const homeLines = wrappedLineCount(match.home, 16);
    const awayLines = wrappedLineCount(match.away, 16);
    const groups = [
      match.conditions.filter((condition) => condition.endsWith(' (both team)')),
      match.conditions.filter((condition) => condition.endsWith(' (home)')),
      match.conditions.filter((condition) => condition.endsWith(' (away)')),
    ].filter((items) => items.length > 0);
    const conditionHeight = groups.reduce(
      (total, items) =>
        total + 36 + items.reduce((count, condition) => {
          const suffixMatch = condition.match(/( \(home\)| \(away\)| \(both team\))$/);
          const label = suffixMatch
            ? condition.slice(0, -suffixMatch[1].length)
            : condition;
          return count + wrappedLineCount(label, 28);
        }, 0) * 30 + 10,
      0,
    );
    const cardHeight = Math.max(
      145,
      conditionHeight + 48,
      Math.max(homeLines, awayLines) * 34 + 92,
    );
    height += cardHeight + 18;
  }
  return Math.max(height + 155, 700);
}

export function splitMatchesIntoImages(matches: SocialMatch[]): SocialMatch[][] {
  const batches: SocialMatch[][] = [];
  let batch: SocialMatch[] = [];
  for (const match of matches) {
    const candidate = [...batch, match];
    const exceedsCount = candidate.length > 5;
    const exceedsHeight = estimatedGraphicHeight(candidate) > MAX_READABLE_CANVAS_HEIGHT;
    if (batch.length > 0 && (exceedsCount || exceedsHeight)) {
      batches.push(batch);
      batch = [match];
    } else {
      batch = candidate;
    }
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

export function renderSocialImage(matches: SocialMatch[]): GeneratedImage {
  const selected = matches;
  const wrapText = (value: string, maxChars: number): string[] => {
    const lines: string[] = [];
    let line = '';
    const words = value
      .split(/\s+/)
      .flatMap((word) =>
        word.length > maxChars
          ? word.match(new RegExp(`.{1,${maxChars}}`, 'g')) ?? [word]
          : [word],
      );
    for (const word of words) {
      if (!line) line = word;
      else if (`${line} ${word}`.length <= maxChars) line += ` ${word}`;
      else {
        lines.push(line);
        line = word;
      }

    }
    if (line) lines.push(line);
    return lines.length ? lines : [''];
  };
  const wrapCondition = (value: string): string[] => {
    const suffixMatch = value.match(/( \(home\)| \(away\)| \(both team\))$/);
    if (!suffixMatch) return wrapText(value, 28);
    const suffix = suffixMatch[1];
    const label = value.slice(0, -suffix.length);
    const lines = wrapText(label, 28);
    lines[lines.length - 1] += suffix;
    return lines;
  };
  let currentY = 235;
  let previousLeague = '';
  let leagueIndex = -1;
  const rows = selected.map((match) => {
    const leagueChanged = match.league !== previousLeague;
    if (leagueChanged) leagueIndex += 1;
    const leagueHeader = leagueChanged
      ? `<rect x="42" y="${currentY}" width="1116" height="34" rx="8" fill="#0a3555" stroke="#19c7ff" stroke-width="1"/>
         <text x="60" y="${currentY + 23}" fill="#19c7ff" font-size="20" font-weight="700" letter-spacing="1.5" font-family="Arial,sans-serif">${escapeXml(match.league.toUpperCase())}</text>`
      : '';
    if (leagueChanged) currentY += 42;
    previousLeague = match.league;
    const homeLines = wrapText(match.home, 16);
    const awayLines = wrapText(match.away, 16);
    const groupedConditions = [
      {
        title: 'SHARED',
        items: match.conditions.filter((condition) =>
          condition.endsWith(' (both team)'),
        ),
      },
      {
        title: match.home,
        items: match.conditions.filter((condition) =>
          condition.endsWith(' (home)'),
        ),
      },
      {
        title: match.away,
        items: match.conditions.filter((condition) =>
          condition.endsWith(' (away)'),
        ),
      },
    ].filter((group) => group.items.length > 0);
    const conditionGroups = groupedConditions.map((group) => ({
      ...group,
      lines: group.items.flatMap((condition) =>
        wrapCondition(
          condition
            .replace(/ \(home\)$/, '')
            .replace(/ \(away\)$/, '')
            .replace(/ \(both team\)$/, ''),
        ),
      ),
    }));
    const conditionContentHeight = conditionGroups.reduce(
      (total, group) => total + 36 + group.lines.length * 30 + 10,
      0,
    );
    const height = Math.max(
      145,
      conditionContentHeight + 48,
      Math.max(homeLines.length, awayLines.length) * 34 + 92,
    );
    const y = currentY;
    currentY += height + 18;
    const accent = ['#19c7ff', '#ff2450', '#2fe878', '#2777ff', '#f5c400'][
      leagueIndex % 5
    ];
    let groupY = y + 48;
    const conditionSections = conditionGroups
      .map((group, groupIndex) => {
        const sectionHeight = 36 + group.lines.length * 30 + 10;
        const section = `
          <rect x="710" y="${groupY}" width="430" height="${sectionHeight - 4}" rx="6" fill="${groupIndex % 2 === 0 ? '#092b49' : '#0b3455'}" stroke="#1a5f82" stroke-width="1"/>
          <text x="724" y="${groupY + 24}" fill="#8bdfff" font-size="18" font-weight="700" letter-spacing=".45" font-family="Arial,sans-serif">${escapeXml(group.title)}</text>
          ${group.lines
            .map((line, lineIndex) => {
              const lineY = groupY + 52 + lineIndex * 30;
              return `<g>
                <circle cx="726" cy="${lineY - 5}" r="6" fill="#20e878"/>
                <path d="M723 ${lineY - 5} l2 2 l5 -6" fill="none" stroke="#03203a" stroke-width="1.5"/>
                <text x="740" y="${lineY}" fill="#f4f7fb" font-size="20" font-family="Arial,sans-serif">${escapeXml(line)}</text>
              </g>`;
            })
            .join('')}`;
        groupY += sectionHeight;
        return section;
      })
      .join('');
    const teamText = (lines: string[], x: number) =>
      lines.map((line, lineIndex) =>
        `<text x="${x}" y="${y + 82 + lineIndex * 32}" fill="#ffffff" font-size="27" font-weight="700" font-family="Arial,sans-serif">${escapeXml(line)}</text>`,
      ).join('');
    return `${leagueHeader}
      <g>
        <rect x="42" y="${y}" width="1116" height="${height}" rx="10" fill="#061b35" stroke="#13c9ff" stroke-width="2"/>
        <rect x="58" y="${y + 7}" width="620" height="${height - 14}" rx="7" fill="#092542" opacity=".72"/>
        <rect x="700" y="${y + 7}" width="442" height="${height - 14}" rx="7" fill="#03172d" opacity=".96"/>
        <rect x="42" y="${y}" width="9" height="${height}" fill="${accent}"/>
        <text x="665" y="${y + 29}" text-anchor="end" fill="#d6f5ff" font-size="15" font-weight="700" letter-spacing=".7" font-family="Arial,sans-serif">${escapeXml(formatBangkokKickoff(match.date))} BKK</text>
        <line x1="78" y1="${y + 42}" x2="665" y2="${y + 42}" stroke="#1a5f82" stroke-width="1"/>
        ${teamText(homeLines, 78)}
        <text x="365" y="${y + 91}" text-anchor="middle" fill="#a7eaff" font-size="25" font-weight="800" font-family="Arial,sans-serif">VS</text>
        ${teamText(awayLines, 415)}
        <line x1="687" y1="${y + 13}" x2="687" y2="${y + height - 13}" stroke="#13c9ff" stroke-width="2"/>
        <text x="724" y="${y + 33}" fill="#19c7ff" font-size="19" font-weight="700" letter-spacing="1" font-family="Arial,sans-serif">KEY STATS</text>
        ${conditionSections}
      </g>`;
  }).join('');

  const canvasHeight = Math.max(currentY + 155, 700);
  const footerY = canvasHeight - 105;
  const empty = selected.length === 0
    ? '<text x="600" y="540" text-anchor="middle" fill="#ffffff" font-size="28" font-family="Arial,sans-serif">No qualifying matches in this service window</text>'
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="${Math.round(canvasHeight * 1600 / 1200)}" viewBox="0 0 1200 ${canvasHeight}">
    <defs>
      <linearGradient id="bg" x2="1" y2="1"><stop stop-color="#020c1d"/><stop offset=".55" stop-color="#062b50"/><stop offset="1" stop-color="#03101f"/></linearGradient>
      <radialGradient id="glow"><stop stop-color="#0e9ed2" stop-opacity=".42"/><stop offset="1" stop-color="#06152c" stop-opacity="0"/></radialGradient>
      <pattern id="pitch" width="80" height="80" patternUnits="userSpaceOnUse"><path d="M0 0h80v80H0z" fill="#063b38"/><path d="M0 0h40v80H0z" fill="#07483f" opacity=".45"/></pattern>
    </defs>
    <rect width="1200" height="${canvasHeight}" fill="url(#bg)"/>
    <circle cx="980" cy="110" r="330" fill="url(#glow)"/>
    <path d="M0 ${canvasHeight - 170} Q300 ${canvasHeight - 290} 600 ${canvasHeight - 170} T1200 ${canvasHeight - 170} V${canvasHeight} H0Z" fill="url(#pitch)" opacity=".72"/>
    <g fill="#ffffff" font-family="Arial,sans-serif">
      <text x="55" y="64" fill="#18c9ff" font-size="22" font-weight="700" letter-spacing="3">GLOBAL FOOTBALL</text>
      <text x="55" y="119" font-size="52" font-weight="800">MATCH INSIGHTS</text>
      <text x="58" y="151" fill="#c9e8ff" font-size="17" letter-spacing="3">STATS / ANALYSIS / SMARTER BETTER INSIGHTS</text>
      <text x="1145" y="63" text-anchor="end" fill="#19c7ff" font-size="16" letter-spacing="3">DIFFERENT LEAGUES</text>
      <text x="1145" y="91" text-anchor="end" fill="#ffffff" font-size="16" letter-spacing="3">SAME PASSION</text>
    </g>
    ${rows}${empty}
    <text x="55" y="${footerY}" fill="#ffffff" font-size="26" font-style="italic" font-family="Arial,sans-serif">Stay tuned for more football insights!</text>
    <text x="55" y="${footerY + 40}" fill="#18c9ff" font-size="17" letter-spacing="2" font-family="Arial,sans-serif">DATA-DRIVEN - WORLDWIDE LEAGUES - MATCH STATS</text>
    <text x="1145" y="${footerY + 60}" text-anchor="end" fill="#19c7ff" font-size="18" font-weight="700" font-family="Arial,sans-serif">SPORT ADVISOR</text>
  </svg>`;
  // Serverless hosts (Vercel) have no system fonts, so bundle our own.
  const fontFiles = ['Regular', 'Bold', 'ExtraBold', 'Italic']
    .map((weight) => join(process.cwd(), 'server', 'fonts', `NotoSans-${weight}.ttf`))
    .filter((file) => existsSync(file));
  const png = new Resvg(svg.replace(/Arial,sans-serif/g, 'Noto Sans'), {
    fitTo: { mode: 'width', value: 1600 },
    font: {
      fontFiles,
      loadSystemFonts: fontFiles.length === 0,
      defaultFontFamily: 'Noto Sans',
      sansSerifFamily: 'Noto Sans',
    },
  }).render().asPng();
  return { data: Buffer.from(png), contentType: 'image/png' };
}

function bangkokWindow(now: Date): { key: string; from: Date; to: Date } {
  const parts = bangkokParts(now);
  const localDate = `${parts.year}-${parts.month}-${parts.day}`;
  const startDate = new Date(`${localDate}T12:00:00+07:00`);
  const endDate = new Date(startDate);
  endDate.setUTCDate(endDate.getUTCDate() + 1);
  return {
    key: bangkokDate(startDate),
    from: startDate,
    to: endDate,
  };
}

function rowsByFixture(rows: TeamStatRow[]): Map<number, TeamStatRow[]> {
  const result = new Map<number, TeamStatRow[]>();
  for (const row of rows) {
    const fixtureId = row.nextFixture?.fixtureId;
    if (fixtureId === undefined) continue;
    const fixtureRows = result.get(fixtureId) ?? [];
    fixtureRows.push(row);
    result.set(fixtureId, fixtureRows);
  }
  return result;
}

function sharedLatestConditions(home: TeamStatRow, away: TeamStatRow): string[] {
  const conditions = (Object.keys(METRIC_LABELS) as MetricKey[])
    .filter((key) => {
      const homeStat = getCriteriaMetricStat(home, key, DEFAULT_CRITERIA);
      const awayStat = getCriteriaMetricStat(away, key, DEFAULT_CRITERIA);
      return (
        metricQualifies(homeStat, DEFAULT_CRITERIA.threshold) &&
        metricQualifies(awayStat, DEFAULT_CRITERIA.threshold)
      );
    })
    .map((key) => METRIC_LABELS[key]);
  const combined: Array<[CombinedMetricKey, MetricKey, MetricKey]> = [
    ['scoreBothH', 'score1H', 'score2H'],
    ['noScoreBothH', 'noScore1H', 'noScore2H'],
    ['cleanSheetBothH', 'cleanSheet1H', 'cleanSheet2H'],
    ['noCleanSheetBothH', 'noCleanSheet1H', 'noCleanSheet2H'],
  ];
  for (const [labelKey, firstKey, secondKey] of combined) {
    const qualifies = (row: TeamStatRow) => {
      const first = getCriteriaMetricStat(row, firstKey, DEFAULT_CRITERIA);
      const second = getCriteriaMetricStat(row, secondKey, DEFAULT_CRITERIA);
      const secondByFixture = new Map(second.history.map((match) => [match.fixtureId, match]));
      const history = first.history.map((match) => {
        const counterpart = secondByFixture.get(match.fixtureId);
        return {
          ...match,
          hit:
            match.hit === null || counterpart?.hit === null || counterpart === undefined
              ? null
              : match.hit && counterpart.hit,
        };
      });
      return metricQualifies(
        aggregateMetric(history, first.impliedPercent),
        DEFAULT_CRITERIA.threshold,
      );
    };
    if (qualifies(home) && qualifies(away)) conditions.push(COMBINED_METRIC_LABELS[labelKey]);
  }
  return conditions;
}

export function selectSocialMatches(
  payload: ScanPayload,
  now: Date = new Date(),
): { windowKey: string; matches: SocialMatch[] } {
  const window = bangkokWindow(now);
  const matches: SocialMatch[] = [];

  for (const fixtureRows of rowsByFixture(payload.rows).values()) {
    if (fixtureRows.length !== 2) continue;
    const first = fixtureRows[0];
    const second = fixtureRows[1];
    const home = first.nextFixture?.home ? first : second;
    const away = home === first ? second : first;
    if (
      home.seasonMatchesPlayed < DEFAULT_CRITERIA.minMatchesPlayed ||
      away.seasonMatchesPlayed < DEFAULT_CRITERIA.minMatchesPlayed
    ) {
      continue;
    }
    const date = home.nextFixture?.date;
    if (!date) continue;
    const fixtureDate = new Date(date);
    if (
      Number.isNaN(fixtureDate.getTime()) ||
      fixtureDate.getTime() < window.from.getTime() ||
      fixtureDate.getTime() >= window.to.getTime()
    ) {
      continue;
    }

    const qualifyingMetrics = (row: TeamStatRow) =>
      (Object.keys(METRIC_LABELS) as MetricKey[]).filter((key) =>
        metricQualifies(
          getCriteriaMetricStat(row, key, DEFAULT_CRITERIA),
          DEFAULT_CRITERIA.threshold,
        ),
      );
    const homeMetrics = qualifyingMetrics(home);
    const awayMetrics = qualifyingMetrics(away);
    if (homeMetrics.length === 0 || awayMetrics.length === 0) continue;

    const conditions = [
      ...homeMetrics
        .filter((key) => awayMetrics.includes(key))
        .map((key) => `${METRIC_LABELS[key]} (both team)`),
      ...homeMetrics
        .filter((key) => !awayMetrics.includes(key))
        .map((key) => `${METRIC_LABELS[key]} (home)`),
      ...awayMetrics
        .filter((key) => !homeMetrics.includes(key))
        .map((key) => `${METRIC_LABELS[key]} (away)`),
    ];

    matches.push({
      fixtureId: home.nextFixture!.fixtureId,
      date,
      leagueId: home.leagueId,
      league: home.leagueName,
      home: home.teamName,
      away: away.teamName,
      conditions,
    });
  }

  matches.sort(
    (a, b) =>
      a.league.localeCompare(b.league) || a.date.localeCompare(b.date),
  );
  return { windowKey: window.key, matches };
}

function topSocialConditions(home: TeamStatRow, away: TeamStatRow): string[] {
  const qualifies = (row: TeamStatRow, key: MetricKey) =>
    metricQualifies(
      getCriteriaMetricStat(row, key, DEFAULT_CRITERIA),
      DEFAULT_CRITERIA.threshold,
    );
  const conditions: string[] = [];

  for (const key of ['over25', 'under25', 'bttsYes'] as MetricKey[]) {
    if (qualifies(home, key) && qualifies(away, key)) {
      conditions.push(`${METRIC_LABELS[key]} (both team)`);
    }
  }

  for (const [firstKey, secondKey] of HEAD_TO_HEAD_DIRECTIONAL_PAIRS) {
    if (qualifies(home, firstKey) && qualifies(away, secondKey)) {
      conditions.push(`${METRIC_LABELS[firstKey]} (home)`);
      conditions.push(`${METRIC_LABELS[secondKey]} (away)`);
    }
    if (qualifies(home, secondKey) && qualifies(away, firstKey)) {
      conditions.push(`${METRIC_LABELS[secondKey]} (home)`);
      conditions.push(`${METRIC_LABELS[firstKey]} (away)`);
    }
  }

  return conditions;
}

export function selectTopSocialMatches(
  payload: ScanPayload,
  now: Date = new Date(),
): { windowKey: string; matches: SocialMatch[] } {
  const window = bangkokWindow(now);
  const matches: SocialMatch[] = [];

  for (const fixtureRows of rowsByFixture(payload.rows).values()) {
    if (fixtureRows.length !== 2) continue;
    const first = fixtureRows[0];
    const second = fixtureRows[1];
    const home = first.nextFixture?.home ? first : second;
    const away = home === first ? second : first;
    if (
      home.seasonMatchesPlayed < DEFAULT_CRITERIA.minMatchesPlayed ||
      away.seasonMatchesPlayed < DEFAULT_CRITERIA.minMatchesPlayed
    ) {
      continue;
    }

    const date = home.nextFixture?.date;
    if (!date) continue;
    const fixtureDate = new Date(date);
    if (
      Number.isNaN(fixtureDate.getTime()) ||
      fixtureDate.getTime() < window.from.getTime() ||
      fixtureDate.getTime() >= window.to.getTime()
    ) {
      continue;
    }

    const conditions = topSocialConditions(home, away);
    if (conditions.length === 0) continue;

    matches.push({
      fixtureId: home.nextFixture!.fixtureId,
      date,
      leagueId: home.leagueId,
      league: home.leagueName,
      home: home.teamName,
      away: away.teamName,
      conditions,
    });
  }

  const leagueRank = (leagueId: number) => {
    const index = TOP_SOCIAL_LEAGUE_ORDER.indexOf(leagueId);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  matches.sort(
    (a, b) =>
      leagueRank(a.leagueId) - leagueRank(b.leagueId) ||
      a.date.localeCompare(b.date),
  );

  const selected: SocialMatch[] = [];
  for (const leagueId of TOP_SOCIAL_LEAGUE_ORDER) {
    for (const match of matches) {
      if (match.leagueId !== leagueId) continue;
      selected.push(match);
      if (selected.length === 5) return { windowKey: window.key, matches: selected };
    }
  }
  return { windowKey: window.key, matches: selected };
}

// TikTok collapses plain "\n" and drops empty lines in API captions. Use CRLF
// line breaks and an invisible braille blank (U+2800) on empty lines.
function toTikTokCaption(caption: string): string {
  return caption
    .split('\n')
    .map((line) => (line.trim() === '' ? '\u2800' : line))
    .join('\r\n');
}

// Clearly-labelled test fixtures for trying the social pipeline when there
// are no real matches.
export const MOCK_SOCIAL_MATCHES: SocialMatch[] = [
  {
    fixtureId: 900001,
    date: new Date(Date.now() + 6 * 3600_000).toISOString(),
    leagueId: 0,
    league: 'Test Post (sample data)',
    home: 'Sample Home FC',
    away: 'Sample Away FC',
    conditions: ['Over 2.5 (both team)', 'BTTS = Yes (home)', 'Score in full-time (away)'],
  },
];

export function buildMockShortCaption(maxLength: number, hashtags: string[]): string {
  return `🧪 TEST POST – sample data\n${buildShortCaption(MOCK_SOCIAL_MATCHES, maxLength - 30, hashtags)}`;
}

export function buildMockSocialCaption(): string {
  return `🧪 TEST POST – sample data, not real matches\n\n${buildSocialCaption(MOCK_SOCIAL_MATCHES)}`;
}

export async function publishToTikTok(
  caption: string,
  imageUrls: string[],
): Promise<string> {
  const token = await getTikTokAccessToken();
  const baseUrl = process.env.TIKTOK_MEDIA_BASE_URL?.trim();
  if (!token || !baseUrl) {
    throw new Error(
      'TikTok OAuth credentials and TIKTOK_MEDIA_BASE_URL are required',
    );
  }

  const creatorResponse = await fetch(
    'https://open.tiktokapis.com/v2/post/publish/creator_info/query/',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
    },
  );
  if (!creatorResponse.ok) {
    throw new Error(
      `TikTok creator info failed (${creatorResponse.status}): ${await creatorResponse.text()}`,
    );
  }
  const creator = (await creatorResponse.json()) as {
    data?: { privacy_level_options?: string[] };
  };
  const privacy =
    process.env.TIKTOK_PRIVACY_LEVEL?.trim() ||
    creator.data?.privacy_level_options?.[0];
  if (!privacy) throw new Error('TikTok returned no usable privacy level');

  const postBody = (privacyLevel: string) => JSON.stringify({
    post_info: {
      description: toTikTokCaption(caption),
      privacy_level: privacyLevel,
      disable_comment: false,
      auto_add_music: false,
    },
    source_info: {
      source: 'PULL_FROM_URL',
      photo_cover_index: 0,
      photo_images: imageUrls,
    },
    post_mode: 'DIRECT_POST',
    media_type: 'PHOTO',
  });
  const sendPost = (privacyLevel: string) =>
    fetch('https://open.tiktokapis.com/v2/post/publish/content/init/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: postBody(privacyLevel),
    });

  let postResponse = await sendPost(privacy);
  if (!postResponse.ok && privacy !== 'SELF_ONLY') {
    const errorText = await postResponse.text();
    // Until TikTok audits the app, only private posts are allowed.
    if (!errorText.includes('unaudited_client_can_only_post_to_private_accounts')) {
      throw new Error(`TikTok publish failed (${postResponse.status}): ${errorText}`);
    }
    console.warn(
      `[social] TikTok app not audited yet; ${privacy} refused, posting as SELF_ONLY instead`,
    );
    postResponse = await sendPost('SELF_ONLY');
  }
  if (!postResponse.ok) {
    throw new Error(
      `TikTok publish failed (${postResponse.status}): ${await postResponse.text()}`,
    );
  }
  const result = (await postResponse.json()) as {
    data?: { publish_id?: string };
    error?: { code?: string; message?: string };
  };
  if (!result.data?.publish_id) {
    throw new Error(
      `TikTok publish returned no publish id: ${result.error?.code || 'unknown'} ${result.error?.message || ''}`,
    );
  }
  return result.data.publish_id;
}

async function publishToFacebook(
  caption: string,
  images: GeneratedImage[],
): Promise<string> {
  const pageId = process.env.FACEBOOK_PAGE_ID;
  const token = process.env.FACEBOOK_PAGE_ACCESS_TOKEN;
  if (!pageId || !token) throw new Error('FACEBOOK_PAGE_ID and FACEBOOK_PAGE_ACCESS_TOKEN are required');

  const mediaIds: string[] = [];
  for (const [index, image] of images.entries()) {
    if (!image.data) {
      throw new Error(`Generated image ${index + 1} has no materialized image data`);
    }

    const form = new FormData();
    form.set('source', new Blob([image.data], {
      type: image.contentType || 'image/png',
    }), `sport-advisor-${index + 1}.png`);
    form.set('published', 'false');
    form.set('access_token', token);
    const uploadResponse = await fetch(
      `https://graph.facebook.com/v21.0/${pageId}/photos`,
      { method: 'POST', body: form },
    );
    if (!uploadResponse.ok) {
      throw new Error(
        `Facebook image ${index + 1} upload failed (${uploadResponse.status}): ${await uploadResponse.text()}`,
      );
    }
    const uploadResult = (await uploadResponse.json()) as { id?: string };
    if (!uploadResult.id) {
      throw new Error(`Facebook image ${index + 1} upload returned no media id`);
    }
    mediaIds.push(uploadResult.id);
  }

  const postBody = new URLSearchParams({
    message: caption,
    access_token: token,
  });
  mediaIds.forEach((mediaId, index) => {
    postBody.set(`attached_media[${index}]`, JSON.stringify({ media_fbid: mediaId }));
  });
  const response = await fetch(
    `https://graph.facebook.com/v21.0/${pageId}/feed`,
    { method: 'POST', body: postBody },
  );
  if (!response.ok) throw new Error(`Facebook failed (${response.status}): ${await response.text()}`);
  const result = (await response.json()) as { post_id?: string; id?: string };
  return result.post_id || result.id || 'unknown';
}

async function publishSocialSelection(
  selection: { windowKey: string; matches: SocialMatch[] },
  now: Date,
  options: { force?: boolean; topFive?: boolean } = {},
) {
  // One post = exactly ONE picture containing at most 5 popular matches.
  const postMatches = selection.matches.slice(0, 5);
  if (postMatches.length === 0) {
    // Never publish an empty (wallpaper-only) picture, even when forced.
    return {
      enabled: true as const,
      posted: 0,
      selected: 0,
      window: selection.windowKey,
      reason: 'no-qualifying-matches',
    };
  }
  const caption = buildSocialCaption(postMatches);
  const images = [renderSocialImage(postMatches)];
  const facebookEnabled =
    Boolean(process.env.FACEBOOK_PAGE_ID && process.env.FACEBOOK_PAGE_ACCESS_TOKEN);
  const tiktokEnabled = Boolean(
    (process.env.TIKTOK_ACCESS_TOKEN || process.env.TIKTOK_REFRESH_TOKEN) &&
      process.env.TIKTOK_MEDIA_BASE_URL,
  );
  if (!facebookEnabled && !tiktokEnabled && !isXConfigured() && !isThreadsConfigured() && !isInstagramConfigured()) {
    return {
      enabled: false as const,
      posted: 0,
      selected: selection.matches.length,
      window: selection.windowKey,
      reason: 'not-configured',
    };
  }

  let facebookPostId: string | undefined;
  let tiktokPostId: string | undefined;
  try {
    if (facebookEnabled) {
      facebookPostId = await publishToFacebook(caption, images);
    }
    if (tiktokEnabled) {
      const mediaBase = process.env.TIKTOK_MEDIA_BASE_URL!.replace(/\/+$/, '');
      // Exactly one picture per post.
      const imageUrls = [
        `${mediaBase}?date=${encodeURIComponent(selection.windowKey)}&selection=top5&batch=0`,
      ];
      // Same caption as Facebook, including line breaks.
      tiktokPostId = await publishToTikTok(caption, imageUrls);
    }
  } catch (error) {
    try {
      await sendSocialFailureEmail(error, now, selection.matches.length);
    } catch (notificationError) {
      console.error('[social] failed to send failure notification email', notificationError);
    }
    throw error;
  }

  // X and Threads run independently: a failure is emailed but does not
  // fail the whole job, so Facebook/TikTok are not re-posted on retry.
  let xPostId: string | undefined;
  let threadsPostId: string | undefined;
  const leagueTags = [
    ...new Set(postMatches.map((match) => hashtagPart(match.league)).filter(Boolean)),
  ];
  if (isXConfigured()) {
    try {
      const xText = buildShortCaption(postMatches, 270, [
        'FootballStats',
        ...leagueTags.slice(0, 2),
      ]);
      xPostId = await publishToX(xText, images[0]);
    } catch (error) {
      console.error('[social] X post failed', error);
      await sendSocialFailureEmail(error, now, selection.matches.length).catch(() => {});
    }
  }
  if (isThreadsConfigured()) {
    try {
      const mediaBase = (
        process.env.SOCIAL_MEDIA_BASE_URL || process.env.TIKTOK_MEDIA_BASE_URL || ''
      ).replace(/\/+$/, '');
      if (!mediaBase) {
        throw new Error('SOCIAL_MEDIA_BASE_URL (or TIKTOK_MEDIA_BASE_URL) is required for Threads');
      }
      const imageUrl = `${mediaBase}?date=${encodeURIComponent(selection.windowKey)}&selection=top5&batch=0&v=${Date.now()}`;
      // Threads turns only one hashtag into a topic tag.
      const threadsText = buildShortCaption(postMatches, 500, ['FootballStats']);
      threadsPostId = await publishToThreads(threadsText, imageUrl);
    } catch (error) {
      console.error('[social] Threads post failed', error);
      await sendSocialFailureEmail(error, now, selection.matches.length).catch(() => {});
    }
  }
  let instagramPostId: string | undefined;
  if (isInstagramConfigured()) {
    try {
      const mediaBase = (
        process.env.SOCIAL_MEDIA_BASE_URL || process.env.TIKTOK_MEDIA_BASE_URL || ''
      ).replace(/\/+$/, '');
      if (!mediaBase) {
        throw new Error('SOCIAL_MEDIA_BASE_URL (or TIKTOK_MEDIA_BASE_URL) is required for Instagram');
      }
      const imageUrl = `${mediaBase}?date=${encodeURIComponent(selection.windowKey)}&selection=top5&batch=0&v=${Date.now()}`;
      instagramPostId = await publishToInstagram(caption, imageUrl);
    } catch (error) {
      console.error('[social] Instagram post failed', error);
      await sendSocialFailureEmail(error, now, selection.matches.length).catch(() => {});
    }
  }
  console.log(
    `[social] published Facebook=${facebookPostId || 'skipped'} TikTok=${tiktokPostId || 'skipped'} X=${xPostId || 'skipped'} Threads=${threadsPostId || 'skipped'} Instagram=${instagramPostId || 'skipped'} images=${images.length} fixtures=${selection.matches.length}`,
  );
  try {
    await markSocialPosted(bangkokDate(now), now, {
      window: selection.windowKey,
      fixtures: postMatches.length,
      facebookPostId,
      tiktokPostId,
      xPostId,
      threadsPostId,
      instagramPostId,
      caption,
    });
  } catch (statusError) {
    console.error('[social] failed to save latest post record', statusError);
  }
  return {
    enabled: true as const,
    posted: 1,
    selected: selection.matches.length,
    window: selection.windowKey,
    images: images.length,
    facebookPostId,
    tiktokPostId,
    xPostId,
    threadsPostId,
    instagramPostId,
  };
}

export async function publishSocialMatches(
  payload: ScanPayload,
  now: Date = new Date(),
  options: { force?: boolean } = {},
) {
  const selection = selectTopSocialMatches(payload, now);
  return publishSocialSelection(selection, now, options);
}

export async function publishTopSocialMatches(
  payload: ScanPayload,
  now: Date = new Date(),
) {
  const selection = selectTopSocialMatches(payload, now);
  if (selection.matches.length === 0) {
    return {
      enabled: true as const,
      posted: 0,
      selected: 0,
      window: selection.windowKey,
      reason: 'no-qualifying-matches',
    };
  }
  return publishSocialSelection(selection, now, { topFive: true });
}

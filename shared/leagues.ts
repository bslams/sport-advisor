import type { CompetitionPhase } from './types.js';

// The 32 top leagues and competitions to scan, with API-Football league IDs.
// League IDs reference: https://dashboard.api-football.com (Leagues endpoint).

export interface LeagueConfig {
  id: number; // API-Football league id
  name: string;
  country: string;
}

export const LEAGUES: LeagueConfig[] = [
  { id: 39, name: 'Premier League', country: 'England' },
  { id: 40, name: 'EFL Championship', country: 'England' },
  { id: 48, name: 'EFL Cup', country: 'England' },
  { id: 45, name: 'FA Cup', country: 'England' },
  { id: 140, name: 'La Liga', country: 'Spain' },
  { id: 78, name: 'Bundesliga', country: 'Germany' },
  { id: 61, name: 'Ligue 1', country: 'France' },
  { id: 135, name: 'Serie A', country: 'Italy' },
  { id: 179, name: 'Premiership', country: 'Scotland' },
  { id: 197, name: 'Super League', country: 'Greece' },
  { id: 88, name: 'Eredivisie', country: 'Netherlands' },
  { id: 98, name: 'J1 League', country: 'Japan' },
  { id: 253, name: 'Major League Soccer', country: 'USA' },
  { id: 772, name: 'North America Leagues Cup', country: 'North America' },
  { id: 292, name: 'K League 1', country: 'South Korea' },
  { id: 169, name: 'Chinese Super League', country: 'China' },
  { id: 188, name: 'A-League', country: 'Australia' },
  { id: 296, name: 'Thai League 1', country: 'Thailand' },
  { id: 307, name: 'Saudi Pro League', country: 'Saudi Arabia' },
  { id: 203, name: 'Süper Lig', country: 'Turkey' },
  { id: 94, name: 'Primeira Liga', country: 'Portugal' },
  { id: 207, name: 'Super League', country: 'Switzerland' },
  { id: 103, name: 'Eliteserien', country: 'Norway' },
  { id: 244, name: 'Veikkausliiga', country: 'Finland' },
  { id: 113, name: 'Allsvenskan', country: 'Sweden' },
  { id: 144, name: 'Jupiler Pro League', country: 'Belgium' },
  { id: 262, name: 'Liga MX', country: 'Mexico' },
  { id: 71, name: 'Série A', country: 'Brazil' },
  { id: 128, name: 'Liga Profesional', country: 'Argentina' },
  { id: 2, name: 'UEFA Champions League', country: 'World' },
  { id: 3, name: 'UEFA Europa League', country: 'World' },
  { id: 848, name: 'UEFA Europa Conference League', country: 'World' },
  { id: 17, name: 'AFC Champions League', country: 'World' },
  { id: 5, name: 'UEFA Nations League', country: 'World' },
];

export const LEAGUE_IDS = LEAGUES.map((l) => l.id);

function normalizeLeagueToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

export function filterLeagueIds(
  ids: readonly number[],
  skipValue?: string,
): number[] {
  const skip = parseSkippedLeagueIds(skipValue);
  return ids.filter((id) => !skip.has(id));
}

export function parseSkippedLeagueIds(
  value?: string,
): Set<number> {
  const skipped = new Set<number>();
  const raw = value ?? process.env.SKIP_LEAGUES ?? process.env.SKIP_LEAGUE_IDS ?? '';
  if (!raw.trim()) return skipped;

  for (const part of raw.split(/[\n,;\s]+/)) {
    const token = part.trim();
    if (!token) continue;

    const asId = Number(token);
    if (Number.isInteger(asId) && asId > 0) {
      skipped.add(asId);
      continue;
    }

    const match = LEAGUES.find(
      (league) =>
        normalizeLeagueToken(league.name) === normalizeLeagueToken(token) ||
        normalizeLeagueToken(league.country) === normalizeLeagueToken(token),
    );
    if (match) skipped.add(match.id);
  }

  return skipped;
}

export function leagueById(id: number): LeagueConfig | undefined {
  return LEAGUES.find((l) => l.id === id);
}

const UEFA_QUALIFICATION_NAMES: Record<number, string> = {
  2: 'UCL qualification',
  3: 'UEFA Europa League qualification',
  848: 'UEFA Europa Conference League qualification',
};

export const UEFA_LEAGUE_IDS = [2, 3, 848] as const;

export function isUefaLeague(leagueId: number): boolean {
  return UEFA_LEAGUE_IDS.includes(leagueId as (typeof UEFA_LEAGUE_IDS)[number]);
}

/**
 * Resolves a UEFA fixture phase from provider-specific round/stage values.
 * TheSportsDB uses round 400 for qualifying; other providers expose text
 * such as "QUALIFICATION" or "PLAY-OFFS".
 */
export function leaguePhaseForRound(
  leagueId: number,
  round: string | number | null | undefined,
): CompetitionPhase {
  if (!UEFA_QUALIFICATION_NAMES[leagueId]) return 'main';

  const value = String(round ?? '').trim().toLowerCase();
  return value === '400' ||
    /qualif|prelim/.test(value) ||
    /^(?:play[- _]?offs?)(?:\b|$)/.test(value)
    ? 'qualification'
    : 'main';
}

/** Returns the display name for a league row and competition phase. */
export function leagueNameForPhase(
  leagueId: number,
  phase: CompetitionPhase = 'main',
): string {
  const league = leagueById(leagueId);
  if (!league) return '';
  return phase === 'qualification'
    ? UEFA_QUALIFICATION_NAMES[leagueId] ?? league.name
    : league.name;
}

/** Returns whether a match log entry belongs to the row's UEFA phase. */
export function matchBelongsToLeaguePhase(
  leagueId: number,
  phase: CompetitionPhase,
  matchPhase?: CompetitionPhase,
): boolean {
  return !isUefaLeague(leagueId) || matchPhase === phase;
}

/** Competitions whose fixtures do not have a league table to rank against. */
const KNOCKOUT_LEAGUE_IDS = new Set([45, 48]); // FA Cup, EFL Cup

/**
 * Returns true for provider round/stage values that represent an elimination
 * phase rather than a league/group table.
 */
export function isKnockoutRound(
  round: string | number | null | undefined,
): boolean {
  const value = String(round ?? '')
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
  if (!value) return false;

  return /\b(?:round\s+of\s+\d+|last\s+\d+|quarter\s+finals?|semi\s+finals?|finals?|knockout|play\s*offs?|preliminary(?:\s+round)?|qualif(?:ication|ying)?|third\s+place)\b/.test(
    value,
  );
}

/** Whether a fixture can be decorated with a current league-table rank. */
export function canUseLeagueRanking(
  leagueId: number,
  round: string | number | null | undefined,
  phase: CompetitionPhase = 'main',
): boolean {
  return (
    phase === 'main' &&
    !KNOCKOUT_LEAGUE_IDS.has(leagueId) &&
    !isKnockoutRound(round)
  );
}

/**
 * Normalizes common provider round formats for the compact `round: ...`
 * display. Elimination-stage names are retained in a readable form.
 */
export function formatRound(
  round: string | number | null | undefined,
): string | null {
  if (round === null || round === undefined) return null;
  const value = String(round).trim();
  if (!value) return null;

  const matchday = value.match(
    /^(?:regular\s+season|league\s+stage|group\s+stage|round|matchday)\s*[-:]?\s*(\d+)$/i,
  );
  if (matchday) return matchday[1];

  const normalized = value
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const labels: Record<string, string> = {
    'last 16': 'Round of 16',
    'round of 16': 'Round of 16',
    'quarter final': 'Quarter-finals',
    'quarter finals': 'Quarter-finals',
    'semi final': 'Semi-finals',
    'semi finals': 'Semi-finals',
    final: 'Final',
    finals: 'Final',
    'third place': 'Third place',
    'group stage': 'Group stage',
    'league stage': 'League stage',
    'regular season': 'Regular season',
  };
  return labels[normalized] ?? value;
}

/** Appends a table rank using the requested `Team (rank)` format. */
export function formatTeamWithRank(teamName: string, rank?: number): string {
  return typeof rank === 'number' && Number.isInteger(rank) && rank > 0
    ? `${teamName} (${rank})`
    : teamName;
}

/** ISO 3166-1 alpha-2 codes (or flagcdn.com subdivision codes for nations
 * without one, e.g. England/Scotland) for each league's `country`, used to
 * render a flag icon next to the league name. `World` (continental
 * competitions like the Champions League) intentionally has no entry — those
 * get no flag. */
const COUNTRY_CODES: Record<string, string> = {
  England: 'gb-eng',
  Spain: 'es',
  Germany: 'de',
  France: 'fr',
  Italy: 'it',
  Scotland: 'gb-sct',
  Greece: 'gr',
  Netherlands: 'nl',
  Japan: 'jp',
  USA: 'us',
  'South Korea': 'kr',
  China: 'cn',
  Australia: 'au',
  Thailand: 'th',
  'Saudi Arabia': 'sa',
  Turkey: 'tr',
  Portugal: 'pt',
  Switzerland: 'ch',
  Norway: 'no',
  Finland: 'fi',
  Sweden: 'se',
  Belgium: 'be',
  Mexico: 'mx',
  Brazil: 'br',
  Argentina: 'ar',
};

/** Returns a flagcdn.com ISO/subdivision country code for a league's
 * `country`, or '' for global/continental competitions (country === 'World')
 * that have no single associated flag. */
export function countryFlagCode(country: string): string {
  if (country === 'World') return '';
  return COUNTRY_CODES[country] ?? '';
}


/**
 * API-Football encodes a season by its starting year. Most leagues starting
 * in Aug run e.g. "2026" for the 2026/27 campaign; calendar-year leagues
 * (J1, MLS, K1, Thai, etc.) use the current year. We default to the current
 * year and allow override via the SEASON env var.
 */
export function currentSeason(now: Date = new Date()): number {
  const envSeason =
    typeof process !== 'undefined' ? process.env?.SEASON?.trim() : undefined;
  if (envSeason) {
    if (/^\d{4}$/.test(envSeason)) return Number(envSeason);
    console.warn('[season] invalid SEASON; using the current calendar year');
  }
  return now.getUTCFullYear();
}

/**
 * Leagues whose provider season is a single calendar year ("2026"). Every
 * other league uses split-year seasons ("2026-2027").
 */
const CALENDAR_YEAR_LEAGUE_IDS = new Set([
  253, // MLS
  772, // Leagues Cup
  292, // K League 1
  169, // Chinese Super League
  103, // Eliteserien
  244, // Veikkausliiga
  113, // Allsvenskan
  71, // Brazil Série A
  128, // Argentina Liga Profesional
]);

/**
 * Leagues that switched from calendar-year to split-year seasons, keyed by the
 * start year of their first split season. J1 played a Feb–Jun 2026 special
 * half-season ("2026") and moved to an autumn–spring calendar from 2026-27.
 */
const SPLIT_SEASON_SINCE: Record<number, number> = {
  98: 2026, // J1 League
};

/** Split-year seasons roll over on 1 July (0-based month index). */
const SPLIT_SEASON_START_MONTH = 6;

export interface LeagueSeasonInfo {
  /** Start year of the provider season (e.g. 2026 for "2026-2027"). */
  startYear: number;
  /** Canonical provider season string for the current season. */
  key: string;
  /** Provider season strings that belong to the current season. */
  current: string[];
  /** Provider season strings for the season before the current one. */
  previous: string[];
  /** Earliest kickoff that can belong to the current season. */
  startIso: string;
}

function isSplitSeasonLeague(leagueId: number, startYear: number): boolean {
  const since = SPLIT_SEASON_SINCE[leagueId];
  if (since !== undefined) return startYear >= since;
  return !CALENDAR_YEAR_LEAGUE_IDS.has(leagueId);
}

/** Resolves a league's current/previous provider season labels and start. */
export function leagueSeasonInfo(
  leagueId: number,
  now: Date = new Date(),
  season: number = currentSeason(now),
): LeagueSeasonInfo {
  const envSeason =
    typeof process !== 'undefined' ? process.env?.SEASON?.trim() : undefined;
  const explicitSeason = /^\d{4}$/.test(envSeason ?? '');
  const splitStartYear =
    explicitSeason || now.getUTCMonth() >= SPLIT_SEASON_START_MONTH
      ? season
      : season - 1;

  if (isSplitSeasonLeague(leagueId, splitStartYear)) {
    const y = splitStartYear;
    const key = `${y}-${y + 1}`;
    const previous = isSplitSeasonLeague(leagueId, y - 1)
      ? [`${y - 1}-${y}`]
      : [`${y}`, `${y - 1}`];
    return {
      startYear: y,
      key,
      current: [key],
      previous,
      startIso: new Date(Date.UTC(y, SPLIT_SEASON_START_MONTH, 1)).toISOString(),
    };
  }

  return {
    startYear: season,
    key: `${season}`,
    current: [`${season}`],
    previous: [`${season - 1}`],
    startIso: new Date(Date.UTC(season, 0, 1)).toISOString(),
  };
}


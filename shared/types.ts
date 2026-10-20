// Shared domain types used by both the React frontend and the serverless API.

/** The 16 scan conditions (corner-kick and handicap removed — no free data). */
export type MetricKey =
  | 'score1H' // scored in 1st half
  | 'noScore1H' // did NOT score in 1st half
  | 'cleanSheet1H' // kept a clean sheet in 1st half (opponent scored 0)
  | 'noCleanSheet1H' // conceded in 1st half (no clean sheet kept in 1H)
  | 'score2H' // scored in 2nd half
  | 'noScore2H' // did NOT score in 2nd half
  | 'cleanSheet2H' // kept a clean sheet in 2nd half (opponent scored 0)
  | 'noCleanSheet2H' // conceded in 2nd half (no clean sheet kept in 2H)
  | 'win1H' // scored more goals than the opponent in 1st half
  | 'loss1H' // scored fewer goals than the opponent in 1st half
  | 'win2H' // scored more goals than the opponent in 2nd half
  | 'loss2H' // scored fewer goals than the opponent in 2nd half
  | 'scoreFT' // scored in full-time (90 min)
  | 'noScoreFT' // did NOT score in full-time
  | 'cleanSheetFT' // kept a clean sheet in full-time (opponent scored 0)
  | 'noCleanSheetFT' // conceded in full-time (no clean sheet kept in FT)
  | 'bttsYes' // both teams to score = yes
  | 'bttsNo' // both teams to score = no
  | 'over25' // total goals over 2.5
  | 'under25'; // total goals under 2.5

export const HEAD_TO_HEAD_DIRECTIONAL_PAIRS: ReadonlyArray<
  readonly [MetricKey, MetricKey]
> = [
  ['scoreFT', 'noCleanSheetFT'],
  ['win1H', 'loss1H'],
  ['win2H', 'loss2H'],
  ['score1H', 'noCleanSheet1H'],
  ['score2H', 'noCleanSheet2H'],
];

export type CombinedMetricKey =
  | 'scoreBothH'
  | 'noScoreBothH'
  | 'cleanSheetBothH'
  | 'noCleanSheetBothH';

export type ScanMetricKey = MetricKey | CombinedMetricKey;

export const METRIC_KEYS: MetricKey[] = [
  'score1H',
  'noScore1H',
  'cleanSheet1H',
  'noCleanSheet1H',
  'win1H',
  'loss1H',
  'score2H',
  'noScore2H',
  'cleanSheet2H',
  'noCleanSheet2H',
  'win2H',
  'loss2H',
  'scoreFT',
  'noScoreFT',
  'cleanSheetFT',
  'noCleanSheetFT',
  'bttsYes',
  'bttsNo',
  'over25',
  'under25',
];

export const METRIC_LABELS: Record<MetricKey, string> = {
  score1H: 'Score in 1st-half',
  noScore1H: 'No score in 1st-half',
  cleanSheet1H: 'Clean sheet 1st-half',
  noCleanSheet1H: 'No clean sheet 1st-half',
  score2H: 'Score in 2nd-half',
  noScore2H: 'No score in 2nd-half',
  cleanSheet2H: 'Clean sheet 2nd-half',
  noCleanSheet2H: 'No clean sheet 2nd-half',
  win1H: 'Win 1st-half',
  loss1H: 'Loss 1st-half',
  win2H: 'Win 2nd-half',
  loss2H: 'Loss 2nd-half',
  scoreFT: 'Score in full-time',
  noScoreFT: 'No score in full-time',
  cleanSheetFT: 'Clean sheet full-time',
  noCleanSheetFT: 'No clean sheet full-time',
  bttsYes: 'BTTS = Yes',
  bttsNo: 'BTTS = No',
  over25: 'Over 2.5 goals',
  under25: 'Under 2.5 goals',
};

export const COMBINED_METRIC_LABELS: Record<CombinedMetricKey, string> = {
  scoreBothH: 'Score both halves',
  noScoreBothH: 'No score both halves',
  cleanSheetBothH: 'Clean sheet both halves',
  noCleanSheetBothH: 'No clean sheet both halves',
};

/** Overall result of a single match from one team's perspective. */
export type MatchOutcome = 'W' | 'D' | 'L';

/** Competition phase used to keep UEFA qualifying and main-stage stats apart. */
export type CompetitionPhase = 'qualification' | 'main';

export type DataSource =
  | 'api-football'
  | 'football-data'
  | 'football-data-couk'
  | 'thesportsdb'
  | 'mock';

export type NormalizedMatchStatus =
  | 'finished'
  | 'scheduled'
  | 'postponed'
  | 'cancelled'
  | 'unknown';

/** A single past match outcome for one metric. */
export interface MatchResult {
  fixtureId: number;
  date: string; // ISO date
  opponent: string;
  /** Whether the condition was met in this match. null = no data available. */
  hit: boolean | null;
  /** Per-team half goals used by display-only half comparison metrics. */
  teamFirstHalfGoals?: number | null;
  opponentFirstHalfGoals?: number | null;
  teamSecondHalfGoals?: number | null;
  opponentSecondHalfGoals?: number | null;
}

/** Aggregated statistics for one metric for one team. */
export interface MetricStat {
  /** Percentage of matches where the condition was met (0-100), null if no data. */
  percent: number | null;
  /** Number of matches actually used in the calculation. */
  sampleSize: number;
  /** Bookmaker odds-implied probability (0-100) for comparison, null if no odds. */
  impliedPercent: number | null;
  /** Whether computed percent beats the bookmaker implied percent. */
  beatsMarket: boolean;
  /** Per-match hit history (most recent first). */
  history: MatchResult[];
  /** Latest-5 hit/miss booleans (most recent first). null = no data. */
  latest5: (boolean | null)[];
}

/** A single past match between two specific teams (for head-to-head display),
 * scoped to one league/competition phase — never mixed across competitions. */
export interface H2HMatch {
  fixtureId: number;
  date: string; // ISO date
  season: number;
  phase?: CompetitionPhase;
  homeTeam: string;
  awayTeam: string;
  homeGoals: number;
  awayGoals: number;
}

/** Provider-neutral match record retained by the persistent cache. */
export interface NormalizedMatch {
  key: string;
  source: DataSource;
  providerMatchId: string;
  leagueId: number;
  season: number;
  phase?: CompetitionPhase;
  status: NormalizedMatchStatus;
  date: string;
  homeTeamId?: string;
  awayTeamId?: string;
  homeTeam: string;
  awayTeam: string;
  homeGoals?: number | null;
  awayGoals?: number | null;
  homeHalfTimeGoals?: number | null;
  awayHalfTimeGoals?: number | null;
  round?: string | number;
  updatedAt: string;
  // Kept only for richer historical merge/debugging in-memory, but not needed
  // for qualification stats. Persisted cache writes strip these large fields to
  // keep Redis payloads compact and within fixed-plan limits.
}

/** A team row in the scan result (one per team-per-league). */
export interface TeamStatRow {
  /** Actual provider for this row when a payload combines fallback sources. */
  dataSource?: DataSource;
  teamId: number;
  teamName: string;
  leagueId: number;
  leagueName: string;
  /** Current tournament/league-table position when the provider supplies one. */
  teamRank?: number;
  /** Number of matches played so far in the current season. */
  seasonMatchesPlayed: number;
  /** Latest-5 overall Win/Draw/Loss results (most recent first), up to 5. */
  form: MatchOutcome[];
  /** Stats computed over the last N matches (the user's input window). */
  lastN: Record<MetricKey, MetricStat>;
  /** Stats computed over the whole current season to date. */
  season: Record<MetricKey, MetricStat>;
  /** Optional statistics for the immediately previous season. */
  previousSeason?: Record<MetricKey, MetricStat>;
  /** Number of matches played in the immediately previous season. */
  previousSeasonMatchesPlayed?: number;
  /** This team's played matches in the current season and league/competition
   * with actual scores, most recent first. */
  matchLog?: H2HMatch[];
  /** Current and immediately previous-season meetings retained for H2H only. */
  h2hMatchLog?: H2HMatch[];
  /** Upcoming fixture info (used for the 7-day scan + email). */
  nextFixture?: {
    fixtureId: number;
    date: string; // ISO
    opponent: string;
    /** Opponent's current table position when available for this fixture. */
    opponentRank?: number;
    home: boolean;
    phase?: CompetitionPhase;
    /** Provider-specific round or matchday, when supplied. */
    round?: string | number;
  };
}

/** Full payload returned by the /api/scan endpoint. */
export interface ScanPayload {
  generatedAt: string; // ISO timestamp of the cached data
  source: DataSource;
  season: number;
  rows: TeamStatRow[];
  /** Provider-normalized current and previous-season matches for persistence. */
  matches?: NormalizedMatch[];
  /** All scheduled events in the next seven days, when supplied by a provider. */
  upcomingMatches?: NormalizedMatch[];
  /** Provider leagues that could not be fully refreshed in this run. */
  incompleteLeagueIds?: number[];
  /** Provider leagues whose refresh completed without a rate-limit response. */
  fetchedLeagueIds?: number[];
  refreshStatus?: {
    date: string;
    attemptedLeagueIds: number[];
    completedLeagueIds: number[];
    failedLeagueIds: number[];
    /** Leagues treated as complete because no configured provider has data. */
    unavailableLeagueIds: number[];
    complete: boolean;
    skipped: boolean;
  };
}

/** User-provided scan criteria. */
export interface ScanCriteria {
  /** Threshold percentage (default 90). Team qualifies if any enabled metric >= this. */
  threshold: number;
  /** Number of latest matches to analyse (default 10). */
  lastN: number;
  /** Minimum number of completed current-season matches required on screen (default 3). */
  minMatchesPlayed: number;
  /** Which metrics participate in the OR match. */
  enabledMetrics: Record<MetricKey, boolean>;
  enabledCombinedMetrics: Record<CombinedMetricKey, boolean>;
}

// Shared domain types used by both the React frontend and the serverless API.

/** The 6 scan conditions (corner-kick and handicap removed — no free data). */
export type MetricKey =
  | 'score1H' // scored in 1st half
  | 'noCleanSheet1H' // conceded in 1st half (no clean sheet kept in 1H)
  | 'bttsYes' // both teams to score = yes
  | 'bttsNo' // both teams to score = no
  | 'over25' // total goals over 2.5
  | 'under25'; // total goals under 2.5

export const METRIC_KEYS: MetricKey[] = [
  'score1H',
  'noCleanSheet1H',
  'bttsYes',
  'bttsNo',
  'over25',
  'under25',
];

export const METRIC_LABELS: Record<MetricKey, string> = {
  score1H: 'Score in 1st-half',
  noCleanSheet1H: 'No clean sheet 1st-half',
  bttsYes: 'BTTS = Yes',
  bttsNo: 'BTTS = No',
  over25: 'Over 2.5 goals',
  under25: 'Under 2.5 goals',
};

/** Overall result of a single match from one team's perspective. */
export type MatchOutcome = 'W' | 'D' | 'L';

/** A single past match outcome for one metric. */
export interface MatchResult {
  fixtureId: number;
  date: string; // ISO date
  opponent: string;
  /** Whether the condition was met in this match. null = no data available. */
  hit: boolean | null;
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

/** A team row in the scan result (one per team-per-league). */
export interface TeamStatRow {
  teamId: number;
  teamName: string;
  leagueId: number;
  leagueName: string;
  /** Number of matches played so far in the current season. */
  seasonMatchesPlayed: number;
  /** Latest-5 overall Win/Draw/Loss results (most recent first), up to 5. */
  form: MatchOutcome[];
  /** Stats computed over the last N matches (the user's input window). */
  lastN: Record<MetricKey, MetricStat>;
  /** Stats computed over the whole current season to date. */
  season: Record<MetricKey, MetricStat>;
  /** Upcoming fixture info (used for the 7-day scan + email). */
  nextFixture?: {
    fixtureId: number;
    date: string; // ISO
    opponent: string;
    home: boolean;
  };
}

/** Full payload returned by the /api/scan endpoint. */
export interface ScanPayload {
  generatedAt: string; // ISO timestamp of the cached data
  source: 'api-football' | 'football-data' | 'football-data-couk' | 'thesportsdb' | 'mock';
  season: number;
  rows: TeamStatRow[];
}

/** User-provided scan criteria. */
export interface ScanCriteria {
  /** Threshold percentage (default 90). Team qualifies if any enabled metric >= this. */
  threshold: number;
  /** Number of latest matches to analyse (default 10). */
  lastN: number;
  /** Which metrics participate in the OR match. */
  enabledMetrics: Record<MetricKey, boolean>;
}

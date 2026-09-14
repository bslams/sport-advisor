import type {
  CombinedMetricKey,
  MetricKey,
  ScanMetricKey,
} from './types.js';

export type BettingMarketKind =
  | 'team_total'
  | 'team_half_total'
  | 'team_half_result'
  | 'match_result'
  | 'both_teams_to_score'
  | 'total_goals'
  | 'team_to_score_both_halves'
  | 'team_clean_sheet';

export type BettingPeriod = 'full_time' | 'first_half' | 'second_half';
export type BettingSelection = 'over' | 'under' | 'yes' | 'no' | 'home' | 'away';

/** Provider-neutral representation of a qualifying label for odds matching. */
export interface BettingMarketMatch {
  metric: ScanMetricKey;
  kind: BettingMarketKind;
  period: BettingPeriod;
  selection: BettingSelection;
  line?: 0.5 | 2.5;
  /** True when the selection applies to the qualifying team, not the opponent. */
  teamSide: 'qualifying_team' | 'opponent' | 'match';
}

const TEAM_TOTAL: Record<
  'scoreFT' | 'noScoreFT' | 'cleanSheetFT' | 'noCleanSheetFT',
  BettingMarketMatch
> = {
  scoreFT: {
    metric: 'scoreFT',
    kind: 'team_total',
    period: 'full_time',
    selection: 'over',
    line: 0.5,
    teamSide: 'qualifying_team',
  },
  noScoreFT: {
    metric: 'noScoreFT',
    kind: 'team_total',
    period: 'full_time',
    selection: 'under',
    line: 0.5,
    teamSide: 'qualifying_team',
  },
  cleanSheetFT: {
    metric: 'cleanSheetFT',
    kind: 'team_total',
    period: 'full_time',
    selection: 'under',
    line: 0.5,
    teamSide: 'opponent',
  },
  noCleanSheetFT: {
    metric: 'noCleanSheetFT',
    kind: 'team_total',
    period: 'full_time',
    selection: 'over',
    line: 0.5,
    teamSide: 'opponent',
  },
};

const HALF_TOTALS: Record<
  'score1H' | 'noScore1H' | 'score2H' | 'noScore2H',
  BettingMarketMatch
> = {
  score1H: {
    metric: 'score1H',
    kind: 'team_half_total',
    period: 'first_half',
    selection: 'over',
    line: 0.5,
    teamSide: 'qualifying_team',
  },
  noScore1H: {
    metric: 'noScore1H',
    kind: 'team_half_total',
    period: 'first_half',
    selection: 'under',
    line: 0.5,
    teamSide: 'qualifying_team',
  },
  score2H: {
    metric: 'score2H',
    kind: 'team_half_total',
    period: 'second_half',
    selection: 'over',
    line: 0.5,
    teamSide: 'qualifying_team',
  },
  noScore2H: {
    metric: 'noScore2H',
    kind: 'team_half_total',
    period: 'second_half',
    selection: 'under',
    line: 0.5,
    teamSide: 'qualifying_team',
  },
};

const HALF_RESULTS: Record<
  'win1H' | 'loss1H' | 'win2H' | 'loss2H',
  BettingMarketMatch
> = {
  win1H: {
    metric: 'win1H',
    kind: 'team_half_result',
    period: 'first_half',
    selection: 'home',
    teamSide: 'qualifying_team',
  },
  loss1H: {
    metric: 'loss1H',
    kind: 'team_half_result',
    period: 'first_half',
    selection: 'away',
    teamSide: 'qualifying_team',
  },
  win2H: {
    metric: 'win2H',
    kind: 'team_half_result',
    period: 'second_half',
    selection: 'home',
    teamSide: 'qualifying_team',
  },
  loss2H: {
    metric: 'loss2H',
    kind: 'team_half_result',
    period: 'second_half',
    selection: 'away',
    teamSide: 'qualifying_team',
  },
};

function cloneMatch(match: BettingMarketMatch): BettingMarketMatch {
  return { ...match };
}

/**
 * Converts an existing qualifying metric into a stable market description.
 * For win/loss metrics, selection is relative to the qualifying team; callers
 * resolve it to 1 or 2 after applying the fixture home/away side.
 */
export function bettingMarketForMetric(
  metric: ScanMetricKey,
): BettingMarketMatch | null {
  if (metric in TEAM_TOTAL) {
    return cloneMatch(TEAM_TOTAL[metric as keyof typeof TEAM_TOTAL]);
  }
  if (metric in HALF_TOTALS) {
    return cloneMatch(HALF_TOTALS[metric as keyof typeof HALF_TOTALS]);
  }
  if (metric in HALF_RESULTS) {
    return cloneMatch(HALF_RESULTS[metric as keyof typeof HALF_RESULTS]);
  }

  switch (metric) {
    case 'bttsYes':
      return {
        metric,
        kind: 'both_teams_to_score',
        period: 'full_time',
        selection: 'yes',
        teamSide: 'match',
      };
    case 'bttsNo':
      return {
        metric,
        kind: 'both_teams_to_score',
        period: 'full_time',
        selection: 'no',
        teamSide: 'match',
      };
    case 'over25':
      return {
        metric,
        kind: 'total_goals',
        period: 'full_time',
        selection: 'over',
        line: 2.5,
        teamSide: 'match',
      };
    case 'under25':
      return {
        metric,
        kind: 'total_goals',
        period: 'full_time',
        selection: 'under',
        line: 2.5,
        teamSide: 'match',
      };
    case 'scoreBothH':
      return {
        metric,
        kind: 'team_to_score_both_halves',
        period: 'full_time',
        selection: 'yes',
        teamSide: 'qualifying_team',
      };
    case 'noScoreBothH':
      return {
        metric,
        kind: 'team_to_score_both_halves',
        period: 'full_time',
        selection: 'no',
        teamSide: 'qualifying_team',
      };
    case 'cleanSheetBothH':
      return {
        metric,
        kind: 'team_clean_sheet',
        period: 'full_time',
        selection: 'yes',
        teamSide: 'qualifying_team',
      };
    case 'noCleanSheetBothH':
      return {
        metric,
        kind: 'team_clean_sheet',
        period: 'full_time',
        selection: 'no',
        teamSide: 'qualifying_team',
      };
    default:
      return null;
  }
}

export function resolveRelativeResultSelection(
  metric: 'win1H' | 'loss1H' | 'win2H' | 'loss2H',
  teamIsHome: boolean,
): 'home' | 'away' {
  const teamWins =
    metric === 'win1H' ||
    metric === 'win2H';
  const qualifyingTeamSelection = teamWins ? 'home' : 'away';
  if (teamIsHome) return qualifyingTeamSelection;
  return qualifyingTeamSelection === 'home' ? 'away' : 'home';
}

export type { CombinedMetricKey, MetricKey };

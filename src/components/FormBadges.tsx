import { H2HMatch, MatchOutcome, TeamStatRow } from '../../shared/types';

interface Props {
  form: MatchOutcome[];
}

// Renders the latest 5 overall results as small W/D/L badges, ordered OLDEST on
// the left → MOST RECENT on the right. `form` arrives most-recent-first, so we
// reverse it for display. Green = win, grey = draw, red = loss.
export function FormBadges({ form }: Props) {
  const ordered = [...(form ?? [])].reverse();
  if (ordered.length === 0) {
    return <span className="text-slate-400">—</span>;
  }

  return (
    <span className="inline-flex items-center gap-0.5">
      {ordered.map((o, i) => {
        const color =
          o === 'W' ? 'bg-qualify' : o === 'L' ? 'bg-fail' : 'bg-slate-400';
        const title = o === 'W' ? 'Win' : o === 'L' ? 'Loss' : 'Draw';
        return (
          <span
            key={i}
            title={title}
            className={`inline-flex h-5 w-5 items-center justify-center rounded text-[10px] font-bold text-white ${color}`}
          >
            {o}
          </span>
        );
      })}
    </span>
  );
}

export function teamRecordCounts(row: TeamStatRow): Record<MatchOutcome, number> {
  const matches = row.matchLog ?? [];
  const season = matches.reduce(
    (latest, match) => Math.max(latest, match.season),
    Number.NEGATIVE_INFINITY,
  );
  return recordCountsForMatches(
    matches.filter((match) => match.season === season),
    row.teamName,
  );
}

export function recordCountsForMatches(
  matches: Array<Pick<H2HMatch, 'homeTeam' | 'awayTeam' | 'homeGoals' | 'awayGoals'>>,
  teamName: string,
): Record<MatchOutcome, number> {
  const normalizedTeamName = teamName.normalize('NFKD').toLowerCase();
  const counts: Record<MatchOutcome, number> = { W: 0, D: 0, L: 0 };

  for (const match of matches) {
    const home =
      match.homeTeam.normalize('NFKD').toLowerCase() === normalizedTeamName;
    const teamGoals = home ? match.homeGoals : match.awayGoals;
    const opponentGoals = home ? match.awayGoals : match.homeGoals;
    if (teamGoals > opponentGoals) counts.W += 1;
    else if (teamGoals < opponentGoals) counts.L += 1;
    else counts.D += 1;
  }

  return counts;
}

export function recordCountClass(
  counts: Record<MatchOutcome, number>,
  outcome: MatchOutcome,
): string {
  return counts[outcome] === Math.max(counts.W, counts.D, counts.L)
    ? 'font-bold'
    : 'font-normal';
}

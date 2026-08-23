import { MatchOutcome } from '../../shared/types';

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

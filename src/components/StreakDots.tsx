interface Props {
  latest5: (boolean | null)[];
}

// Renders up to 5 little circles for the latest 5 matches, ordered OLDEST on
// the left → MOST RECENT on the right. `latest5` arrives most-recent-first, so
// we reverse it for display. Green = qualify, red = not qualify, grey = no data.
export function StreakDots({ latest5 }: Props) {
  const ordered = [...latest5].reverse();
  const padded = [
    ...Array.from({ length: Math.max(0, 5 - ordered.length) }, () => null),
    ...ordered,
  ];
  return (
    <span className="inline-flex items-center gap-0.5">
      {padded.map((v, i) => {
        const color =
          v === null ? 'bg-slate-300' : v ? 'bg-qualify' : 'bg-fail';
        const title = v === null ? 'no data' : v ? 'qualify' : 'not qualify';
        return (
          <span
            key={i}
            title={title}
            className={`inline-block h-2.5 w-2.5 rounded-full ${color}`}
          />
        );
      })}
    </span>
  );
}

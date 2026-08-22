interface Props {
  latest5: (boolean | null)[];
}

// Renders up to 5 little circles (most recent first): green = qualify,
// red = not qualify, grey = no data.
export function StreakDots({ latest5 }: Props) {
  return (
    <span className="inline-flex items-center gap-0.5">
      {latest5.map((v, i) => {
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
      {latest5.length === 0 && (
        <span className="text-xs text-slate-400">—</span>
      )}
    </span>
  );
}


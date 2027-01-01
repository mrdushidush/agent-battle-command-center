import type { ReactNode } from 'react';

/** `names` and **strong words** inside a line */
function inline(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith('`'))
      return (
        <code key={i} className="rounded-sm bg-white/10 px-1 font-mono text-[0.9em] text-amber-100">
          {part.slice(1, -1)}
        </code>
      );
    return (
      <strong key={i} className="font-semibold text-gray-100">
        {inline(part.slice(2, -2))}
      </strong>
    );
  });
}

/** A short text of a model: its lists, names and headings, without the marks they are written with */
export function Prose({ children, className = '' }: { children: string; className?: string }) {
  const lines = children.trim().split('\n');
  let code = false;
  return (
    <div className={`font-sans leading-snug ${className}`}>
      {lines.map((line, i) => {
        if (/^\s*```/.test(line)) {
          code = !code;
          return null;
        }
        if (code) return <pre key={i} className="whitespace-pre-wrap break-words bg-black/50 px-2 font-mono text-[0.9em] text-gray-200">{line || ' '}</pre>;
        if (!line.trim()) return <div key={i} className="h-2" />;
        const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
        if (heading) return <p key={i} className="mt-2 font-semibold text-gray-100">{inline(heading[1]!)}</p>;
        const item = /^(\s*)([-*•]|\d+[.)])\s+(.*)$/.exec(line);
        if (!item) return <p key={i}>{inline(line)}</p>;
        return (
          <p key={i} className="flex gap-2" style={{ paddingLeft: `${Math.min(item[1]!.length, 8) * 0.5}em` }}>
            <span className="shrink-0 text-gray-500">{/\d/.test(item[2]!) ? item[2] : '•'}</span>
            <span className="min-w-0">{inline(item[3]!)}</span>
          </p>
        );
      })}
    </div>
  );
}

import { useState } from 'react';
import { Button } from './Button';

/** Asks for words to send along. Enter sends, Shift and Enter begins a new line, Escape leaves. */
export function Words({ label, busy, trouble, onSend, onCancel }: { label: string; busy: boolean; trouble: string; onSend: (words: string) => void; onCancel: () => void }) {
  const [words, setWords] = useState('');
  const send = () => void (words.trim() && onSend(words.trim()));
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <label className="block space-y-2 text-gray-200">
        <span className="block">{label}</span>
        <textarea
          autoFocus
          rows={3}
          value={words}
          onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              onCancel();
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          className="block w-full resize-y rounded-sm border border-white/20 bg-black/60 p-2 text-gray-100"
        />
      </label>
      <div className="flex gap-2">
        <Button strong disabled={busy || !words.trim()} onClick={send}>
          Send
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
      {trouble && (
        <p role="alert" className="text-rose-300">
          {trouble}
        </p>
      )}
    </form>
  );
}

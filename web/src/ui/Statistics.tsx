import { type ReactNode, useMemo, useState } from 'react';
import { type Past, type Tally, median, statistics } from '../log/statistics';
import { allEvents, useCampaign, watch } from '../log/store';
import { clockText } from '../war/wallScreen';
import { word } from '../war/words';
import { Button } from './Button';
import { Panel } from './Order';

/** What an end looks like: a colour, and a sign for who cannot tell the colours apart */
const ENDS = {
  won: { colour: '#35ffb0', sign: '✓' },
  lost: { colour: '#ff3f82', sign: '✗' },
  stopped: { colour: '#6f7f8a', sign: '–' },
  open: { colour: '#ffb454', sign: '…' },
};
const PARTS = ['won', 'lost', 'stopped'] as const;
const name = (end: keyof typeof ENDS) => (end === 'stopped' ? 'Stopped by you' : end === 'open' ? 'Not finished' : word(end));

const time = (ms: number | null) => (ms === null ? '' : clockText(ms / 1000));
const many = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} million` : n >= 1e4 ? `${Math.round(n / 1000)} thousand` : String(n));
const sum = (t: Tally) => t.won + t.lost + t.stopped;
const long = (ms: number) => {
  const minutes = Math.round(ms / 60000);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

function Tile({ name, children, more }: { name: string; children: ReactNode; more?: string }) {
  return (
    <div className="min-w-36 flex-1 rounded-sm bg-white/5 px-3 py-2">
      <p className="text-gray-400">{name}</p>
      <p className="font-sans text-2xl font-semibold text-gray-100">{children}</p>
      {more && <p className="text-gray-400">{more}</p>}
    </div>
  );
}

/** One row as a bar: how many were won, lost and stopped, all rows to one scale */
function Bar({ tally, most }: { tally: Tally; most: number }) {
  return (
    <div className="flex h-3 gap-[2px]" style={{ width: `${(sum(tally) / most) * 100}%` }} title={PARTS.filter((p) => tally[p]).map((p) => `${tally[p]} ${name(p).toLowerCase()}`).join(', ')}>
      {PARTS.filter((p) => tally[p]).map((p) => (
        <span key={p} className="last:rounded-r" style={{ flexGrow: tally[p], flexBasis: 0, backgroundColor: ENDS[p].colour }} />
      ))}
    </div>
  );
}

const head = 'pb-1 pr-4 text-left font-normal text-gray-400';
const number = 'py-0.5 pr-4 text-right tabular-nums';

/** Won and lost for each of several things, as bars and as numbers */
function Table({ of, rows, extra }: { of: string; rows: { name: string; tally: Tally; extra?: string }[]; extra?: string }) {
  const most = Math.max(1, ...rows.map((r) => sum(r.tally)));
  return (
    <table className="w-full text-gray-200">
      <thead>
        <tr>
          <th className={head}>{of}</th>
          <th className={`${head} w-2/5`} />
          <th className={`${head} text-right!`}>{word('won')}</th>
          <th className={`${head} text-right!`}>{word('lost')}</th>
          <th className={`${head} text-right!`} title="Without a second try">
            First try
          </th>
          <th className={`${head} text-right!`} title="Half of the tasks took less than this, half of them more">
            Typical time
          </th>
          {extra && <th className={`${head} text-right!`}>{extra}</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ name, tally, extra: more }) => (
          <tr key={name} className={sum(tally) ? '' : 'text-gray-500'}>
            <th scope="row" className="max-w-64 truncate py-0.5 pr-4 text-left font-normal" title={name}>
              {name}
            </th>
            <td className="border-l border-white/20 py-0.5 pr-4">{sum(tally) > 0 && <Bar tally={tally} most={most} />}</td>
            <td className={number}>{sum(tally) > 0 && tally.won}</td>
            <td className={number}>{sum(tally) > 0 && tally.lost}</td>
            <td className={number}>{sum(tally) > 0 && tally.atOnce}</td>
            <td className={number}>{time(median(tally.times))}</td>
            {extra && <td className={number}>{more}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm text-gray-100">{title}</h3>
      {children}
    </section>
  );
}

const SHOWN = 12;

function Orders({ orders, onWatch }: { orders: readonly Past[]; onWatch: (order: number) => void }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <ul className="divide-y divide-white/5">
        {orders.slice(0, all ? undefined : SHOWN).map((o) => (
          <li key={o.id} className="flex items-center gap-3 py-1">
            <span aria-hidden="true" className="w-3 text-center" style={{ color: ENDS[o.end].colour }}>
              {ENDS[o.end].sign}
            </span>
            <span className="min-w-0 flex-1 truncate text-gray-100" title={o.title}>
              {o.title}
            </span>
            <span className="w-28 text-gray-400">{o.accepted ? 'Accepted' : name(o.end)}</span>
            <span className="w-28 text-right text-gray-400">{[o.tasks > 1 && `${o.tasks} tasks`, o.tries > o.tasks && `${o.tries} tries`].filter(Boolean).join(', ')}</span>
            <span className="w-14 text-right tabular-nums">{time(o.worked)}</span>
            <Button onClick={() => onWatch(o.id)}>Watch again</Button>
          </li>
        ))}
      </ul>
      {!all && orders.length > SHOWN && <Button onClick={() => setAll(true)}>Show all {orders.length}</Button>}
    </>
  );
}

/** How the crew did in this project */
export function StatisticsPanel({ onClose }: { onClose: () => void }) {
  const { about, tasks } = useCampaign();
  // the list of tasks is a new one whenever something happened
  const all = useMemo(() => statistics(allEvents()), [tasks]);
  const decided = all.all.won + all.all.lost;
  const rated = Array.from({ length: 10 }, (_, i) => ({ name: `Level ${i + 1}`, tally: all.levels.get(i + 1) ?? { won: 0, lost: 0, stopped: 0, atOnce: 0, times: [] } }));
  const unrated = all.levels.get(0);
  return (
    <Panel label="Statistics" title="Statistics" subject={about?.repo} hint={about?.path} onClose={onClose}>
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-3">
        {decided + all.all.stopped === 0 ? (
          <p>No task has ended here yet. Give an order, and come back when it is done.</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <Tile name={`Tasks ${word('won').toLowerCase()}`} more={decided ? `${Math.round((all.all.won / decided) * 100)}% of ${decided}` : undefined}>
                {all.all.won}
              </Tile>
              <Tile name="With the first try" more={decided ? `${Math.round((all.all.atOnce / decided) * 100)}%` : undefined}>
                {all.all.atOnce}
              </Tile>
              <Tile name="Accepted by you" more="on your branch">
                {all.accepted}
              </Tile>
              <Tile name="Time at work">{long(all.worked)}</Tile>
              <Tile name="The model wrote" more={`tokens, and read ${many(all.read)}`}>
                {many(all.written)}
              </Tile>
            </div>
            <Part title="By level">
              <p className="flex gap-4 text-gray-400">
                {PARTS.map((p) => (
                  <span key={p} className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-[2px]" style={{ backgroundColor: ENDS[p].colour }} />
                    {name(p)}
                  </span>
                ))}
                <span>1 is a line or two, 10 is hard for anybody.</span>
              </p>
              <Table of="Level" rows={unrated ? [...rated, { name: 'Not rated', tally: unrated }] : rated} />
            </Part>
            {all.models.length > 0 && (
              <Part title="By model">
                <Table of="Model" extra="Tokens a second" rows={all.models.map((m) => ({ name: m.name, tally: m, extra: m.writing ? String(Math.round(m.written / (m.writing / 1000))) : '' }))} />
              </Part>
            )}
            {all.reviewers.length > 0 && (
              <Part title="Reviews">
                <ul className="space-y-1">
                  {all.reviewers.map((r) => (
                    <li key={r.name}>
                      <span className="text-gray-100">{r.name}</span> read {r.read === 1 ? '1 result' : `${r.read} results`}, found nothing in {r.clean} and sent {r.sentBack} back.
                      {r.failed > 0 && ` ${r.failed} ${r.failed === 1 ? 'review' : 'reviews'} did not work.`}
                      {r.read > 0 && ` ${time(r.ms / r.read)} for each`}
                      {r.tokens > 0 && `, ${many(r.tokens)} tokens in all`}
                      {r.microDollars > 0 && `, $${(r.microDollars / 1e6).toFixed(2)}`}
                    </li>
                  ))}
                </ul>
              </Part>
            )}
            <Part title="Orders">
              <Orders orders={all.orders} onWatch={(order) => watch(order) && onClose()} />
            </Part>
          </>
        )}
      </div>
    </Panel>
  );
}

import { ArrowLeft, ChevronRight, CirclePlus, PenLine, Redo2, Search, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Drawing, titles } from './Drawings';
import './style.css';

const modes = ['Gallery', 'Index', 'Desk'];
const inks = ['#18222b', '#2857ca', '#c44423'];
type Stroke = { d: string; color: string };
function coordinates(e: React.PointerEvent<SVGSVGElement>) {
  const matrix = e.currentTarget.getScreenCTM()!;
  const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
  return point.x.toFixed(2) + ' ' + point.y.toFixed(2);
}

function App() {
  const [mode, choose] = useState(0);
  const [active, open] = useState<number | null>(null);
  const [query, search] = useState('');
  const [color, pick] = useState(inks[0]);
  const [grid, setGrid] = useState('Dots');
  const [history, save] = useState<Record<number, Stroke[]>>({});
  const [redo, remember] = useState<Stroke[]>([]);
  const [draft, draw] = useState<Stroke | null>(null);
  const entries = titles
    .map((name, id) => ({ name, id }))
    .filter((e) => e.name.toLowerCase().includes(query.trim().toLowerCase()));
  const strokes = active === null ? [] : (history[active] ?? []);
  function enter(id: number | null) {
    open(id);
    remember([]);
    draw(null);
  }
  function update(next: Stroke[]) {
    if (active !== null) save({ ...history, [active]: next });
  }
  const study = (
    <nav aria-label="Layout study">
      {modes.map((m, i) => (
        <button key={m} aria-pressed={i === mode} onClick={() => choose(i)}>
          {m}
        </button>
      ))}
    </nav>
  );
  return (
    <div className={'study mode' + mode}>
      <header>
        {active === null ? (
          <strong>Drawings</strong>
        ) : (
          <button onClick={() => enter(null)}>
            <ArrowLeft />
            Library
          </button>
        )}
        {study}
      </header>
      {active === null ? (
        <main>
          <section>
            <h1>{mode === 2 ? 'On my desk' : 'My library'}</h1>
            <label>
              <Search />
              <input
                placeholder="Find a drawing"
                aria-label="Find a drawing"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <button className="new" onClick={() => enter(titles.length)}>
              <CirclePlus />
              Blank canvas
            </button>
          </section>
          <div className="shelf">
            {entries.map(({ name, id }) => (
              <button key={id} onClick={() => enter(id)} className="note">
                <div className="paper">
                  <Drawing index={id} />
                </div>
                <span>{name}</span>
                <small>{['Today', 'Yesterday', 'Monday', '12 Dec', '11 Dec', '8 Dec'][id]}</small>
                <ChevronRight />
              </button>
            ))}
          </div>
          {!entries.length && (
            <p>
              No drawings match. <button onClick={() => search('')}>Clear search</button>
            </p>
          )}
        </main>
      ) : (
        <article className={grid}>
          <h2>{titles[active] ?? 'Scratch paper'}</h2>
          <svg
            className="ink"
            aria-label="Drawing area"
            viewBox="-70 -35 500 284"
            onPointerDown={(e) => {
              if (!e.isPrimary || e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              draw({ color, d: 'M' + coordinates(e) + 'l.1 .1' });
            }}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const line = 'L' + coordinates(e);
              draw((old) => old && { ...old, d: old.d + line });
            }}
            onLostPointerCapture={() => {
              if (draft) {
                update([...strokes, draft]);
                remember([]);
                draw(null);
              }
            }}
          >
            {active < titles.length && <Drawing index={active} />}
            {(draft ? [...strokes, draft] : strokes).map((s, i) => (
              <path
                key={i}
                d={s.d}
                stroke={s.color}
                strokeWidth="3"
                vectorEffect="non-scaling-stroke"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}
          </svg>
          <aside aria-label="Drawing tools">
            {inks.map((ink, i) => (
              <button
                key={ink}
                aria-label={['Black', 'Blue', 'Red'][i]}
                aria-pressed={ink === color}
                style={{ color: ink }}
                onClick={() => pick(ink)}
              >
                <PenLine />
              </button>
            ))}
            <button
              aria-label="Undo"
              disabled={!strokes.length}
              onClick={() => {
                remember([...redo, strokes[strokes.length - 1]]);
                update(strokes.slice(0, -1));
              }}
            >
              <Undo2 />
            </button>
            <button
              aria-label="Redo"
              disabled={!redo.length}
              onClick={() => {
                update([...strokes, redo[redo.length - 1]]);
                remember(redo.slice(0, -1));
              }}
            >
              <Redo2 />
            </button>
            <select aria-label="Paper" value={grid} onChange={(e) => setGrid(e.target.value)}>
              {['Dots', 'Grid', 'Plain'].map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
          </aside>
        </article>
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);

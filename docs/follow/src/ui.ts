// Small DOM helpers for the control panel. Each control reads its starting value from the HTML.

export const $ = <T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T => {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`Missing ${selector}`);
  return el;
};

/** Calls `apply` with the range's value now and on every change, and shows it in the matching output. */
export const range = (id: string, show: (v: number) => string, apply: (v: number) => void): void => {
  const input = $<HTMLInputElement>(`#${id}`),
    out = document.getElementById(`${id}Out`);
  const update = () => {
    const v = Number(input.value);
    if (out) out.textContent = show(v);
    apply(v);
  };
  input.addEventListener('input', update);
  update();
};

export const checkbox = (id: string, apply: (on: boolean) => void): void => {
  const input = $<HTMLInputElement>(`#${id}`);
  input.addEventListener('change', () => apply(input.checked));
  apply(input.checked);
};

export const select = <T extends string>(id: string, apply: (v: T) => void): HTMLSelectElement => {
  const el = $<HTMLSelectElement>(`#${id}`);
  el.addEventListener('change', () => apply(el.value as T));
  apply(el.value as T);
  return el;
};

export const radios = <T extends string>(name: string, apply: (v: T) => void): void => {
  const inputs = [...document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)];
  for (const input of inputs) input.addEventListener('change', () => input.checked && apply(input.value as T));
  const checked = inputs.find(i => i.checked);
  if (checked) apply(checked.value as T);
};

export const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

export const clock = (ms: number): string => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** A table with one row per number and one column per follower, updated in place. */
export const numbersTable = (body: HTMLElement, rows: readonly string[], columns: number) => {
  const cells = rows.map(label => {
    const tr = document.createElement('tr'),
      th = document.createElement('th');
    th.scope = 'row';
    th.textContent = label;
    tr.append(th);
    const tds = Array.from({ length: columns }, () => tr.appendChild(document.createElement('td')));
    body.append(tr);
    return tds;
  });
  return (values: readonly (readonly string[])[]) => {
    values.forEach((column, c) => {
      column.forEach((v, r) => {
        if (cells[r][c].textContent !== v) cells[r][c].textContent = v;
      });
    });
  };
};

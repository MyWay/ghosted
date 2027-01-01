type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

const STREAM = 'x-web:graphql-request-stream';
const DRAIN = 'x-web:graphql-request-stream-drain';
const STARTED = 0;
const COMPLETED = 1;
const OK = 0;

/**
 * X's current web client can answer a page's first requests on the server and stream the responses
 * inside the HTML, so they never go through fetch. Without them a list would be missing its first
 * page. Observes that stream and reports each response as if it had been fetched.
 *
 * Chunks are JSON arrays of `{ kind: started, key, requestId, name }` and `{ kind: completed, key,
 * requestId, result }`, where `key` is the query id followed by its variables as JSON. They arrive
 * as STREAM events; those sent before X's app is ready are replayed through the function it passes
 * in its DRAIN event. Must run before X's own scripts; `root` must see events before `document`.
 */
export function observeStream(root: EventTarget, onResponse: (url: string, body: unknown) => void): void {
  const names = new Map<string, string>();
  /** Responses already reported: one can arrive both as an event and in the replay. */
  const reported = new Set<string>();

  const read = (chunk: unknown) => {
    if (typeof chunk !== 'string') return;
    let items: unknown;
    try {
      items = JSON.parse(chunk);
    } catch {
      return;
    }
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!isObj(item) || typeof item.key !== 'string') continue;
      const id = `${String(item.requestId)} ${item.key}`;
      if (item.kind === STARTED && typeof item.name === 'string') names.set(id, item.name);
      if (item.kind !== COMPLETED) continue;
      const name = names.get(id);
      const vars = item.key.indexOf('{');
      if (!name || reported.has(id) || vars < 1 || !isObj(item.result) || item.result.kind !== OK) continue;
      reported.add(id);
      onResponse(`/graphql/${item.key.slice(0, vars)}/${name}?variables=${encodeURIComponent(item.key.slice(vars))}`, item.result.value);
    }
  };
  const safely = (chunk: unknown) => {
    try {
      read(chunk);
    } catch {
      /* never break the page */
    }
  };

  root.addEventListener(STREAM, (ev) => safely((ev as CustomEvent<unknown>).detail), true);
  root.addEventListener(
    DRAIN,
    (ev) => {
      const drain = (ev as CustomEvent<unknown>).detail;
      if (typeof drain !== 'function') return;
      try {
        Object.defineProperty(ev, 'detail', {
          value: (chunk: unknown) => {
            safely(chunk);
            return drain(chunk);
          },
        });
      } catch {
        /* X still gets its own function */
      }
    },
    true,
  );
}

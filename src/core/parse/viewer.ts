type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export interface ViewerIdentity {
  id: string;
  handle: string;
}

/** The logged-in account's id and handle from a `viewerQuery` response (X's current web client). */
export function parseViewer(body: unknown): ViewerIdentity | null {
  let node: unknown = body;
  for (const key of ['data', 'viewer', 'user_results', 'result']) {
    if (!isObj(node)) return null;
    node = node[key];
  }
  if (!isObj(node) || !isObj(node.core)) return null;
  const id = node.rest_id;
  const handle = node.core.screen_name;
  if (typeof id !== 'string' || !/^\d+$/.test(id)) return null;
  if (typeof handle !== 'string' || !/^[A-Za-z0-9_]{1,15}$/.test(handle)) return null;
  return { id, handle };
}

/**
 * The same response with everything but the id and handle removed. `viewerQuery` also carries
 * private details (birthdate, subscriptions), which must never leave the page.
 */
export function trimViewer(body: unknown): unknown {
  const viewer = parseViewer(body);
  if (!viewer) return null;
  return { data: { viewer: { user_results: { result: { rest_id: viewer.id, core: { screen_name: viewer.handle } } } } } };
}

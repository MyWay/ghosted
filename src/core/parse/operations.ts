import type { ListKind } from '../types';

export type OperationName = 'Following' | 'Followers' | 'BlueVerifiedFollowers' | 'UserByScreenName' | 'Viewer';

/**
 * X's operation names -> ours. X's older web client (`responsive-web`) calls
 * `x.com/i/api/graphql/<id>/Followers`; the current one (`x-web`) calls
 * `api.x.com/graphql/<id>/followersQuery`.
 */
const OPERATIONS = new Map<string, OperationName>([
  ['Following', 'Following'],
  ['Followers', 'Followers'],
  ['BlueVerifiedFollowers', 'BlueVerifiedFollowers'],
  ['UserByScreenName', 'UserByScreenName'],
  ['followingQuery', 'Following'],
  ['followersQuery', 'Followers'],
  ['viewerQuery', 'Viewer'],
]);
const GRAPHQL_RE = /^(?:\/i\/api)?\/graphql\/[^/]+\/([A-Za-z]+)/;

/**
 * Cheap test for the page hook: is this request one the background wants to see? Kept next to
 * `OPERATIONS` so the two cannot drift apart.
 */
const CAPTURE_RE =
  /\/graphql\/[^/]+\/(?:Following|Followers|UserByScreenName|followingQuery|followersQuery|viewerQuery)(?:[/?]|$)|\/1\.1\/friendships\/destroy\.json/;

export const shouldCapture = (url: string) => CAPTURE_RE.test(url);

export interface OperationInfo {
  op: OperationName;
  userId?: string;
  screenName?: string;
  cursor?: string;
  /**
   * The current web client asks for a profile twice: first a short version without counts or
   * relationship flags, then the full one. True for the short one, which must not be read as an answer.
   */
  partial?: boolean;
}

/** Identify a captured request. Returns null for anything we do not care about. */
export function parseOperationUrl(url: string): OperationInfo | null {
  let u: URL;
  try {
    u = new URL(url, 'https://x.com');
  } catch {
    return null;
  }
  const op = OPERATIONS.get(GRAPHQL_RE.exec(u.pathname)?.[1] ?? '');
  if (!op) return null;
  let vars: Record<string, unknown> = {};
  const raw = u.searchParams.get('variables');
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') vars = parsed as Record<string, unknown>;
    } catch {
      /* ignore */
    }
  }
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  return {
    op,
    userId: str(vars.userId),
    screenName: str(vars.screen_name) ?? str(vars.screenName),
    cursor: str(vars.cursor),
    ...(vars.withIdentity === false ? { partial: true } : {}),
  };
}

/**
 * Whose list a request is for. The older client names the account by id, the current one only by
 * handle, which is compared with the handle X itself reported for `ownerId` ('unknown' until then).
 */
export function listOwner(info: OperationInfo, ownerId: string, ownerHandle: string | undefined): 'own' | 'other' | 'unknown' {
  if (info.userId) return info.userId === ownerId ? 'own' : 'other';
  if (!info.screenName) return 'other';
  if (!ownerHandle) return 'unknown';
  return info.screenName.toLowerCase() === ownerHandle.toLowerCase() ? 'own' : 'other';
}

export function opToKind(op: OperationName): ListKind | null {
  if (op === 'Following') return 'following';
  if (op === 'Followers') return 'followers';
  return null;
}

const UNFOLLOW_RE = /\/1\.1\/friendships\/destroy\.json/;

export const isUnfollowUrl = (url: string) => UNFOLLOW_RE.test(url);

/**
 * User id from a captured x.com unfollow (friendships/destroy.json): the request body carries
 * `user_id`, the response is the unfollowed user object.
 */
export function parseUnfollow(url: string, requestBody: string | undefined, responseBody: unknown): string | null {
  if (!isUnfollowUrl(url)) return null;
  const fromBody = requestBody ? new URLSearchParams(requestBody).get('user_id') : null;
  if (fromBody && /^\d+$/.test(fromBody)) return fromBody;
  const r = responseBody as { id_str?: unknown } | null;
  return r && typeof r.id_str === 'string' && /^\d+$/.test(r.id_str) ? r.id_str : null;
}

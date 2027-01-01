import { describe, expect, it } from 'vitest';
import { isUnfollowUrl, listOwner, opToKind, parseOperationUrl, parseUnfollow, shouldCapture } from '../src/core/parse/operations';

/** X's current web client (`x-web`), which replaced `responsive-web`. */
const url = (op: string, vars: unknown) => `https://api.x.com/graphql/QID-1_a/${op}?variables=${encodeURIComponent(JSON.stringify(vars))}`;

describe('x-web requests', () => {
  it('recognises the list operations, which name the account by handle', () => {
    const first = parseOperationUrl(url('followersQuery', { screenName: 'Me', count: 20, cursor: null }))!;
    expect(first).toEqual({ op: 'Followers', userId: undefined, screenName: 'Me', cursor: undefined });
    expect(opToKind(first.op)).toBe('followers');
    const next = parseOperationUrl(url('followingQuery', { screenName: 'Me', count: 20, cursor: 'c|1' }))!;
    expect(opToKind(next.op)).toBe('following');
    expect(next.cursor).toBe('c|1');
  });

  it('captures both clients and nothing else', () => {
    for (const op of ['followersQuery', 'followingQuery', 'UserByScreenName']) expect(shouldCapture(url(op, {}))).toBe(true);
    for (const op of ['Followers', 'Following', 'UserByScreenName']) expect(shouldCapture(`https://x.com/i/api/graphql/Q/${op}?variables={}`)).toBe(true);
    for (const op of ['userFollowersQuery', 'verifiedFollowersQuery', 'followersYouFollowQuery', 'HomeTimeline']) {
      expect(shouldCapture(url(op, {}))).toBe(false);
      expect(parseOperationUrl(url(op, {}))).toBeNull();
    }
  });

  it('reads an unfollow sent to api.x.com', () => {
    const destroy = 'https://api.x.com/1.1/friendships/destroy.json';
    expect(shouldCapture(destroy)).toBe(true);
    expect(isUnfollowUrl(destroy)).toBe(true);
    expect(parseUnfollow(destroy, 'user_id=123', null)).toBe('123');
  });
});

describe('listOwner', () => {
  const info = (vars: unknown) => parseOperationUrl(url('followersQuery', vars))!;
  it('compares ids when X sends one, else handles, ignoring case', () => {
    expect(listOwner(info({ userId: '1' }), '1', undefined)).toBe('own');
    expect(listOwner(info({ userId: '2' }), '1', 'me')).toBe('other');
    expect(listOwner(info({ screenName: 'ME' }), '1', 'me')).toBe('own');
    expect(listOwner(info({ screenName: 'someone' }), '1', 'me')).toBe('other');
  });
  it('never guesses: no handle known yet, or no account in the request', () => {
    expect(listOwner(info({ screenName: 'me' }), '1', undefined)).toBe('unknown');
    expect(listOwner(info({}), '1', 'me')).toBe('other');
  });
});

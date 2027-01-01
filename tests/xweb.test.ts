import { describe, expect, it } from 'vitest';
import { readProfile } from '../src/core/autoscan';
import { isUnfollowUrl, listOwner, opToKind, parseOperationUrl, parseUnfollow, shouldCapture } from '../src/core/parse/operations';
import { parseProfile, parseUserResult } from '../src/core/parse/user';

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

  it('tells the short profile request from the full one', () => {
    expect(parseOperationUrl(url('UserByScreenName', { screenName: 'me', withIdentity: false }))?.partial).toBe(true);
    expect(parseOperationUrl(url('UserByScreenName', { screenName: 'me', withIdentity: true }))?.partial).toBeUndefined();
    expect(parseOperationUrl('https://x.com/i/api/graphql/Q/UserByScreenName?variables=%7B%22screen_name%22%3A%22me%22%7D')).toEqual({
      op: 'UserByScreenName',
      userId: undefined,
      screenName: 'me',
      cursor: undefined,
    });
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

describe('x-web profiles', () => {
  const body = (result: Record<string, unknown>) => ({ data: { user_result_by_screen_name: { id: 'x', result: { __typename: 'User', rest_id: '7', core: { screen_name: 'me', name: 'Me' }, ...result } } } });

  it('reads id, handle and counts', () => {
    expect(parseProfile(body({ relationship_counts: { followers: 120, following: 80 } }))).toEqual({ id: '7', handle: 'me', followersCount: 120, followingCount: 80 });
  });
  it('answers whether a profile follows you', () => {
    expect(readProfile(200, body({ relationship_perspectives: { followed_by: true } }), '7')).toBe('follows');
    expect(readProfile(200, body({ relationship_perspectives: { followed_by: false } }), '7')).toBe('left');
    expect(readProfile(200, body({ relationship_perspectives: { followed_by: true } }), '8')).toBeNull();
  });
  it('reads the verified flag from its new place', () => {
    const parsed = parseUserResult(body({ verification: { is_blue_verified: true } }).data.user_result_by_screen_name.result);
    expect(parsed).toMatchObject({ kind: 'ok', user: { isVerified: true } });
  });
});

import { describe, expect, it } from 'vitest';
import { readProfile } from '../src/core/autoscan';
import { isUnfollowUrl, listOwner, opToKind, parseOperationUrl, parseUnfollow, shouldCapture } from '../src/core/parse/operations';
import { parseTimelinePage } from '../src/core/parse/timeline';
import { parseProfile, parseUserResult } from '../src/core/parse/user';
import { parseViewer, trimViewer } from '../src/core/parse/viewer';
import { applyPage, evaluate } from '../src/core/session';
import { mkUsers, timelineBody, xwebTimelineBody } from './helpers';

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
    for (const op of ['followersQuery', 'followingQuery', 'viewerQuery', 'UserByScreenName']) expect(shouldCapture(url(op, {}))).toBe(true);
    for (const op of ['Followers', 'Following', 'UserByScreenName']) expect(shouldCapture(`https://x.com/i/api/graphql/Q/${op}?variables={}`)).toBe(true);
    for (const op of ['userFollowersQuery', 'verifiedFollowersQuery', 'followersYouFollowQuery', 'viewerQueryX', 'HomeTimeline']) {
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

describe('x-web lists', () => {
  it('parses users, flags and cursors', () => {
    const page = parseTimelinePage(xwebTimelineBody('followers', mkUsers(1, 3, { followedBy: true, following: false }), 'next|1'))!;
    expect(page.users.map((u) => u.id)).toEqual(['1', '2', '3']);
    expect(page.users[0]).toMatchObject({ handle: 'user1', followsYou: true, youFollow: false, isVerified: true, isProtected: false });
    expect(page).toMatchObject({ bottomCursor: 'next|1', topCursor: 'top1', warnings: 0 });
    expect(page.terminated).toBeUndefined();
  });

  it('counts suspended accounts as unavailable', () => {
    const gone = { entry_id: 'user-8', content: { __typename: 'TimelineTimelineItem', itemContent: { user_results: { result: { __typename: 'UserUnavailable' } } } } };
    expect(parseTimelinePage(xwebTimelineBody('following', mkUsers(1, 1), 'c', { extra: [gone] }))).toMatchObject({ unavailable: 1, unavailableIds: ['8'], warnings: 0 });
  });

  it('ends the scan when X terminates the list, even with a bottom cursor and users on the page', () => {
    const scan = (direction: string) => {
      const last = parseTimelinePage(xwebTimelineBody('followers', mkUsers(1, 5), 'more|1', { terminate: direction }))!;
      return applyPage(null, { ownerId: '9', kind: 'followers', page: last, collectedTotal: 5, now: 1 });
    };
    expect(evaluate(scan('Bottom'), 5).status).toBe('complete');
    expect(evaluate(scan('TopAndBottom'), 5).status).toBe('complete');
    expect(evaluate(scan('Top'), 5).status).toBe('collecting');
  });

  it('leaves the older format as it was', () => {
    expect(parseTimelinePage(timelineBody(mkUsers(1, 2), 'c'))).toMatchObject({ bottomCursor: 'c', warnings: 0 });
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

describe('viewer', () => {
  const viewer = (result: unknown) => ({ data: { viewer: { claims: ['secret-claim'], user_results: { result } } } });
  const me = { __typename: 'User', rest_id: '42', core: { screen_name: 'me_1', name: 'Me' }, legacy_extended_profile: { birthdate: { year: 1990 } } };

  it('reads who is logged in', () => {
    expect(parseViewer(viewer(me))).toEqual({ id: '42', handle: 'me_1' });
    expect(parseViewer({ data: { viewer: null } })).toBeNull();
    expect(parseViewer(viewer({ rest_id: '42', core: { screen_name: '../evil' } }))).toBeNull();
    expect(parseViewer(null)).toBeNull();
  });
  it('drops everything private before the response leaves the page', () => {
    const trimmed = trimViewer(viewer(me));
    expect(parseViewer(trimmed)).toEqual({ id: '42', handle: 'me_1' });
    expect(JSON.stringify(trimmed)).not.toMatch(/birthdate|1990|secret-claim/);
    expect(trimViewer({ errors: [] })).toBeNull();
  });
});

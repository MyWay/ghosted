import { browser } from 'wxt/browser';
import { ownerIdFromTwid } from '../core/owner';
import { isUnfollowUrl, listOwner, opToKind, parseOperationUrl, parseUnfollow } from '../core/parse/operations';
import { parseApiErrors, parseTimelinePage } from '../core/parse/timeline';
import { numericPaths, parseProfile, profileResult } from '../core/parse/user';
import { parseViewer } from '../core/parse/viewer';
import type { ListKind } from '../core/types';
import { Repo, migrateLegacyDb } from '../db/repo';
import { ProfileChecks } from '../checks';
import type {
  BridgeReadyReply,
  CaptureReply,
  CommandReply,
  ScanFinishedReply,
  ToBackground,
} from '../messages';
import { notifyEvents, sendBrowser, testChannel } from '../notify';
import { refreshBadge } from '../notify/badge';
import { findBoomerangs, withoutRepeats } from '../core/follows';
import { planCheck, type CheckPlan, type LastCommits, type ListSizes } from '../core/plan';
import type { EventRow } from '../db/schema';
import { PACES, asPace, randomIn } from '../core/pace';
import { HOLD_GRACE_MS, resumeAfterLimit, resumeAfterPage } from '../core/ratelimit';
import {
  PROFILE_WAIT_MS,
  advanceToList,
  afterKindDone,
  answerBridgeReady,
  isOtherTabsList,
  newAutoScan,
  stepOf,
  urlFor,
  type AutoScan,
} from '../core/autoscan';

const repo = new Repo();

const RATE_LIMITED_TEXT =
  'X is limiting requests, so the check stopped. Your next check picks up the list that did not finish.';

const checks = new ProfileChecks({
  repo,
  now: () => Date.now(),
  load: () => getAutoScan(),
  save: (scan) => (scan ? browser.storage.session.set({ autoscan: scan }) : browser.storage.session.remove('autoscan')),
  open: (tabId, url) => browser.tabs.update(tabId, { url }).then(() => {}, () => {}),
  later: (fn, ms) => void setTimeout(() => void enqueue(fn), ms),
  pause: async () => randomIn(PACES[asPace(await repo.getSetting('pace', undefined))].checkWaitMs),
  notify: (ownerId, events) => {
    void refreshBadge(repo).catch(() => {});
    notifyCommitted(ownerId, events);
  },
  tell: (tabId, msg) => browser.tabs.sendMessage(tabId, msg).then(() => {}, () => {}),
  rateLimited: async () => {
    const now = Date.now();
    await setHealth({ lastRateLimitAt: now, lastRateLimit: { at: now, kind: 'profile-checks' } });
    await sendBrowser('Ghosted', RATE_LIMITED_TEXT);
  },
});

// Long enough for a slow check of a large account.
const AUTOSCAN_TTL_MS = 3 * 60 * 60 * 1000;
const NEXT_LIST_ALARM = 'autoscan-next-list';
const RESUME_NOTIFICATION = 'resume-check';
const DEFAULT_REMINDER_HOURS = 24;

/** Serialize capture handling so page batches never interleave their DB transactions. */
let queue: Promise<unknown> = Promise.resolve();
const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
};

async function currentOwnerId(): Promise<string | undefined> {
  for (const url of ['https://x.com', 'https://twitter.com']) {
    try {
      const cookie = await browser.cookies.get({ url, name: 'twid' });
      const id = ownerIdFromTwid(cookie?.value);
      if (id) return id;
    } catch {
      /* try the next origin */
    }
  }
  return undefined;
}

async function setHealth(patch: Record<string, unknown>) {
  const prev = await repo.getSetting<Record<string, unknown>>('health', {});
  await repo.setSetting('health', { ...prev, ...patch });
}

const handleKey = (ownerId: string) => `handle:${ownerId}`;

/**
 * X reported this handle for the logged-in account. It is also stored per account id: list requests
 * name the account by handle, and after an account switch `ownerHandle` alone could still be the
 * previous account's, whose list would then be recorded as this one's.
 */
async function rememberHandle(ownerId: string, handle: string) {
  await repo.setSetting('ownerHandle', handle);
  await repo.setSetting(handleKey(ownerId), handle);
}

async function handleCapture(msg: Extract<ToBackground, { type: 'capture' }>, tabId?: number): Promise<CaptureReply> {
  const now = Date.now();
  const info = parseOperationUrl(msg.url);
  const unfollow = !info && isUnfollowUrl(msg.url);
  if (!info && !unfollow) return { handled: false, ignored: 'irrelevant' };

  const ownerId = await currentOwnerId();
  if (!ownerId) return { handled: false, ignored: 'unknown-owner' };
  if ((await repo.getSetting('ownerId', undefined)) !== ownerId) await repo.setSetting('ownerId', ownerId);

  if (unfollow) {
    // You clicked Unfollow on x.com: lets the diff tell "you unfollowed" from "account vanished".
    const userId = msg.status >= 200 && msg.status < 300 ? parseUnfollow(msg.url, msg.requestBody, msg.body) : null;
    if (userId) await repo.recordMyUnfollow(ownerId, userId, now);
    return { handled: false, ignored: 'irrelevant' };
  }
  if (!info) return { handled: false, ignored: 'irrelevant' };

  if (info.op === 'Viewer') {
    const viewer = parseViewer(msg.body);
    if (viewer?.id === ownerId) await rememberHandle(ownerId, viewer.handle);
    return { handled: true, ignored: 'irrelevant' };
  }

  if (info.op === 'UserByScreenName') {
    // The short version of a profile has no counts or relationship flags: wait for the full one.
    if (info.partial && msg.status >= 200 && msg.status < 300) return { handled: true, ignored: 'irrelevant' };
    await checks.onProfile(tabId, msg.status, msg.body);
    const profile = msg.body ? parseProfile(msg.body) : null;
    if (profile && profile.id === ownerId) {
      await repo.setProfileCounts(ownerId, profile.followersCount, profile.followingCount, now);
      await rememberHandle(ownerId, profile.handle);
      // Counts missing means X changed where it keeps them: record the response's shape (field
      // names only, no values) so it can be found and fixed from the diagnostics.
      const missing = profile.followersCount === undefined || profile.followingCount === undefined;
      await setHealth({ profileShape: missing ? numericPaths(profileResult(msg.body)) : null });
      // An assisted check is waiting on the profile page for this count: now open the list.
      await moveToList(tabId);
    }
    return { handled: true, ignored: 'irrelevant' };
  }

  const kind = opToKind(info.op);
  if (!kind) return { handled: false, ignored: 'irrelevant' };
  const owner = listOwner(info, ownerId, await repo.getSetting<string | undefined>(handleKey(ownerId), undefined));
  if (owner !== 'own') return { handled: false, ignored: owner === 'other' ? 'not-owner' : 'unknown-owner' };

  const check = await getAutoScan();
  const checkTab = check && check.tabId !== tabId ? await browser.tabs.get(check.tabId).catch(() => undefined) : undefined;
  if (isOtherTabsList(check, tabId, kind, checkTab?.url)) return { handled: false, ignored: 'irrelevant' };

  const expected = await repo.expectedCount(ownerId, kind, now);

  if (msg.status === 429 || msg.status === 403) {
    // Only a 429 is a limit that resets; a 403 is X refusing the request, which waiting does not fix.
    return onListLimit({ ownerId, kind, msg, now, expected, reason: `HTTP ${msg.status}`, canWait: msg.status === 429 });
  }

  const apiError = parseApiErrors(msg.body);
  const page = msg.status >= 200 && msg.status < 300 && msg.body ? parseTimelinePage(msg.body) : null;
  if (!page && apiError) {
    // X answered with an error payload (often a 200 rate limit), not a format change.
    if (apiError.rateLimited) {
      return onListLimit({ ownerId, kind, msg, now, expected, reason: apiError.message, message: apiError.message, canWait: true });
    }
    await repo.failCurrentScan(ownerId, kind, `X error: ${apiError.message}`, now);
    return { handled: true, kind, status: 'error', reason: apiError.message, rateLimited: apiError.rateLimited, expected };
  }
  if (!page) {
    // Unrecognised body: never diff, never guess. Surface it in the health indicator.
    await repo.failCurrentScan(ownerId, kind, 'unrecognised response shape', now);
    await setHealth({ lastParseError: { at: now, op: info.op, status: msg.status } });
    return { handled: true, kind, status: 'error', reason: 'unrecognised response shape', expected };
  }

  // Only an assisted check can visit the profiles of followers who seem to have left.
  const verify = !!check && check.tabId === tabId;
  const result = await repo.ingestPage({ ownerId, kind, requestCursor: info.cursor, page, now, verify });
  // X's own rate-limit headers on the latest list page: the window size and how much of it is left.
  await setHealth({ lastCaptureAt: now, lastParseError: null, lastListHeaders: msg.rateLimit ? { kind, at: now, ...msg.rateLimit } : null });
  if (result.committed?.events.length) {
    await refreshBadge(repo);
    notifyCommitted(ownerId, result.committed.events);
  }
  // That page used the last request X allows for now: wait for the reset before asking for more.
  const resumeAt = result.status === 'collecting' ? resumeAfterPage(msg.rateLimit, now) : undefined;
  if (resumeAt !== undefined) await repo.holdCurrentScan(ownerId, kind, resumeAt + HOLD_GRACE_MS);
  return {
    handled: true,
    kind,
    status: result.status,
    reason: result.reason,
    collected: result.collected,
    expected,
    ...(result.committed?.baseline ? { baseline: true } : {}),
    ...(resumeAt !== undefined ? { resumeAt } : {}),
  };
}

/**
 * X refused a list page. Record what it said and how far the scan got (so limits can be told from
 * breakage), then keep the scan waiting for X's limit to reset. The page keeps its place in the
 * list, so the same request works again afterwards. When waiting cannot help, the scan fails.
 */
async function onListLimit(a: {
  ownerId: string;
  kind: ListKind;
  msg: Extract<ToBackground, { type: 'capture' }>;
  now: number;
  expected: number | undefined;
  reason: string;
  message?: string;
  canWait: boolean;
}): Promise<CaptureReply> {
  const { ownerId, kind, msg, now } = a;
  const resumeAt = a.canWait ? resumeAfterLimit(msg.rateLimit, now) : undefined;
  await setHealth({
    lastRateLimitAt: now,
    lastRateLimit: {
      at: now,
      kind,
      status: msg.status,
      ...(a.message ? { message: a.message } : {}),
      headers: msg.rateLimit ?? null,
      resumeAt: resumeAt ?? null,
      ...(await repo.collectingProgress(ownerId, kind)),
    },
  });
  if (resumeAt === undefined) {
    await repo.failCurrentScan(ownerId, kind, a.message ? `X error: ${a.message}` : `${a.reason} from X`, now);
    return { handled: true, kind, status: 'error', reason: a.reason, rateLimited: true, expected: a.expected };
  }
  // No scan yet (the limit hit before the first page) is fine: the retried first page starts one.
  await repo.holdCurrentScan(ownerId, kind, resumeAt + HOLD_GRACE_MS);
  return { handled: true, kind, status: 'collecting', reason: a.reason, rateLimited: true, resumeAt, expected: a.expected };
}

/**
 * Alert about a committed scan, minus departures the other list already reported. Not awaited by
 * callers: a slow alert service must never hold up the capture queue (and with it the check).
 */
function notifyCommitted(ownerId: string, events: EventRow[]): void {
  void (async () => {
    const history = await repo.allEvents(ownerId);
    await notifyEvents(withoutRepeats(events, history), {
      account: await repo.getSetting<string | undefined>('ownerHandle', undefined),
      boomerangs: new Map(findBoomerangs(history).map((b) => [b.userId, b.cycles])),
    });
  })().catch(() => {});
}

/**
 * Which lists a requested check actually reads. A full check skips lists with a fresh committed
 * scan: X limits how much one session may read, and re-reading a fresh list spends the budget the
 * stale list needs to ever finish (a check that dies near the end used to restart both lists).
 */
async function planScan(kinds: ListKind[], now = Date.now()): Promise<CheckPlan> {
  if (kinds.length < 2) return { kinds, skipped: [] };
  const ownerId = await repo.getSetting<string | undefined>('ownerId', undefined);
  if (!ownerId) return planCheck(kinds, {}, now);
  const lastCommitAt: LastCommits = {};
  for (const kind of ['followers', 'following'] as ListKind[]) {
    const last = await repo.lastCommit(ownerId, kind);
    if (last?.endedAt) lastCommitAt[kind] = last.endedAt;
  }
  // Profile counts of any age: list sizes change slowly, and only their rough size matters here.
  const profile = await repo.getSetting<{ followersCount?: number; followingCount?: number } | null>(`profile:${ownerId}`, null);
  const sizes: ListSizes = { followers: profile?.followersCount, following: profile?.followingCount };
  return planCheck(kinds, lastCommitAt, now, sizes);
}

async function startScan(kinds: ListKind[]): Promise<CommandReply> {
  const handle = await repo.getSetting<string | undefined>('ownerHandle', undefined);
  if (!handle) return { ok: false, error: 'Open x.com once while logged in so the extension can learn your handle.' };
  const plan = await planScan(kinds);
  if (!plan.kinds.length) return { ok: false, error: 'Nothing to check right now.' };
  const [active] = await browser.tabs.query({ active: true, currentWindow: true });
  const onX = active?.id !== undefined && /^https:\/\/(x|twitter)\.com\//.test(active.url ?? '');
  // Placeholder tab id: the real one is known only after the tab is opened.
  const draft = newAutoScan(-1, plan.kinds, handle, Date.now(), plan.skipped);
  const url = urlFor(draft);
  const tab = onX ? await browser.tabs.update(active.id!, { url }) : await browser.tabs.create({ url, active: true });
  if (tab?.id === undefined) return { ok: false, error: 'Could not open a tab.' };
  await browser.storage.session.set({ autoscan: { ...draft, tabId: tab.id } });
  return { ok: true };
}

async function getAutoScan(): Promise<AutoScan | undefined> {
  const { autoscan } = await browser.storage.session.get('autoscan');
  const scan = autoscan as AutoScan | undefined;
  if (scan && Date.now() - scan.startedAt > AUTOSCAN_TTL_MS) {
    await browser.storage.session.remove('autoscan');
    return undefined;
  }
  return scan;
}

/** Profile phase is over (count captured, or we stopped waiting): send the tab to the list page. */
async function moveToList(tabId?: number, step?: number) {
  const next = advanceToList(await getAutoScan(), tabId, Date.now(), step);
  if (!next) return;
  await browser.storage.session.set({ autoscan: next });
  await browser.tabs.update(next.tabId, { url: urlFor(next) }).catch(() => {});
}

async function handleBridgeReady(msg: { path: string }, tabId: number | undefined): Promise<BridgeReadyReply> {
  const scan = await getAutoScan();
  const answer = answerBridgeReady(scan, tabId, msg.path);
  // A profile that never answers (renamed, suspended, slow) counts as a check without an answer.
  if (answer.checking && scan) checks.pageReady(scan);
  // If X never sends the profile count (cached, or the request changed), do not hang: carry on without it.
  // The timer only applies to this profile step; a later one has its own.
  if (answer.waitForProfile && scan) {
    const step = scan.startedAt;
    setTimeout(() => void moveToList(tabId, step), PROFILE_WAIT_MS);
  }
  return {
    autoscroll: answer.autoscroll,
    pace: asPace(await repo.getSetting('pace', undefined)),
    ...(answer.autoscroll && scan ? { step: stepOf(scan) } : {}),
    ...(answer.autoscroll && scan?.skipped?.length ? { skipped: scan.skipped } : {}),
    ...(answer.checking ? { checking: answer.checking } : {}),
  };
}

async function handleScanFinished(msg: Extract<ToBackground, { type: 'scan-finished' }>): Promise<ScanFinishedReply> {
  const scan = await getAutoScan();
  if (!scan) return { ok: true };
  const aborted = msg.outcome === 'stopped' || msg.outcome === 'rate-limited' || msg.outcome === 'timeout';
  const next = aborted ? null : afterKindDone(scan, Date.now());
  if (next) {
    await browser.storage.session.set({ autoscan: next });
    // Small pause so two full scans are not back-to-back.
    const wait = randomIn(PACES[asPace(await repo.getSetting('pace', undefined))].betweenListsMs);
    // The background script can be stopped after ~30s idle, so long pauses use an alarm, not a timer.
    if (wait >= 30_000) browser.alarms.create(NEXT_LIST_ALARM, { when: Date.now() + wait });
    else setTimeout(() => void openNextList(), wait);
    return { ok: true, next: { kind: next.kinds[0], inMs: wait } };
  }
  if (!aborted) {
    // Lists done: visit the profiles of followers who seem to have left before reporting them.
    const n = await checks.start(scan);
    if (n) return { ok: true, checks: n };
  }
  // Stopped: departures held for a profile check wait for the next check.
  await browser.storage.session.remove('autoscan');
  if (msg.outcome === 'rate-limited') {
    // The scan may still be waiting for a reset the check gave up on: close it.
    const ownerId = await repo.getSetting<string | undefined>('ownerId', undefined);
    if (ownerId) await repo.failCurrentScan(ownerId, msg.kind, 'X kept limiting requests', Date.now());
    await sendBrowser('Ghosted', RATE_LIMITED_TEXT);
  }
  return { ok: true };
}

async function openNextList() {
  const scan = await getAutoScan();
  if (scan) await browser.tabs.update(scan.tabId, { url: urlFor(scan) }).catch(() => {});
}

/** Bring the check's tab to the front: it continues the list once it is visible. */
async function focusCheckTab() {
  const scan = await getAutoScan();
  if (!scan) return;
  try {
    const tab = await browser.tabs.update(scan.tabId, { active: true });
    if (tab?.windowId !== undefined) await browser.windows.update(tab.windowId, { focused: true });
  } catch {
    /* tab closed, or no window API (Firefox for Android) */
  }
}

async function checkScanDue() {
  const ownerId = await repo.getSetting<string | undefined>('ownerId', undefined);
  if (!ownerId) return;
  const hours = await repo.getSetting('reminderHours', DEFAULT_REMINDER_HOURS);
  if (!hours) return;
  const last = await repo.lastCommit(ownerId, 'following');
  const stale = !last || Date.now() - (last.endedAt ?? 0) > hours * 3_600_000;
  const snoozedUntil = await repo.getSetting('snoozedUntil', 0);
  if (stale && Date.now() > snoozedUntil) {
    await sendBrowser('Ghosted', 'Time for a check. Click to see who unfollowed you.', 'scan-due');
    await repo.setSetting('snoozedUntil', Date.now() + hours * 3_600_000 / 2);
  }
}

export default defineBackground(() => {
  void migrateLegacyDb(repo.db)
    .catch(() => {})
    .then(() => refreshBadge(repo))
    .catch(() => {});

  browser.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
    const msg = raw as ToBackground;
    const respond = (p: Promise<unknown>) => {
      p.then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message ?? e) }));
      return true;
    };
    switch (msg?.type) {
      case 'capture':
        return respond(enqueue(() => handleCapture(msg, sender.tab?.id)));
      case 'bridge-ready':
        return respond(handleBridgeReady(msg, sender.tab?.id));
      case 'owner-handle':
        return respond(repo.setSetting('ownerHandle', msg.handle).then(() => ({ ok: true })));
      case 'scan-finished':
        return respond(enqueue(() => handleScanFinished(msg)));
      case 'resume-ready':
        return respond(
          sendBrowser('Ghosted', "X's limit has reset. Open the X tab to finish your check.", RESUME_NOTIFICATION).then(() => ({ ok: true })),
        );
      case 'stop-checks':
        return respond(enqueue(() => checks.stop()).then(() => ({ ok: true })));
      case 'start-scan':
        return respond(startScan(msg.kinds));
      case 'resolve-review':
        return respond(
          enqueue(async () => {
            const r = await repo.resolveReview(msg.scanId, msg.accept);
            if (r?.events.length) {
              await refreshBadge(repo);
              notifyCommitted(r.events[0].ownerId, r.events);
            }
            return { ok: true };
          }),
        );
      case 'test-notify':
        return respond(
          repo.getSetting<string | undefined>('ownerHandle', undefined).then((h) => testChannel(msg.channel, h)).then(() => ({ ok: true })),
        );
      default:
        return false;
    }
  });

  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === 'install') void browser.tabs.create({ url: browser.runtime.getURL('/welcome.html') });
  });

  browser.alarms.create('stale-sessions', { periodInMinutes: 5 });
  browser.alarms.create('scan-due', { periodInMinutes: 60 });
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === 'stale-sessions') void enqueue(() => repo.abandonStale(Date.now()));
    if (alarm.name === 'stale-sessions') void enqueue(() => checks.expire());
    if (alarm.name === 'scan-due') void checkScanDue();
    if (alarm.name === NEXT_LIST_ALARM) void openNextList();
  });

  browser.notifications.onClicked.addListener((id) => {
    if (id === 'scan-due') void startScan(['following', 'followers']);
    if (id === RESUME_NOTIFICATION) void focusCheckTab();
    browser.notifications.clear(id);
  });
});

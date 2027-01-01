import { browser } from 'wxt/browser';
import { handleFromProfileHref } from '../core/owner';
import type { ListKind } from '../core/types';
import {
  CHANNEL,
  type BridgeReadyReply,
  type CaptureReply,
  type ChecksDone,
  type PageCapture,
  type ScanFinishedReply,
  type ToBackground,
  rateLimitFrom,
} from '../messages';
import { AutoScroller } from '../bridge/autoscroll';
import { PACES, asPace, type Pace } from '../core/pace';
import { Overlay } from '../bridge/overlay';

async function send<T>(msg: ToBackground): Promise<T | undefined> {
  try {
    return (await browser.runtime.sendMessage(msg)) as T;
  } catch {
    return undefined; // extension reloaded / background asleep: drop silently
  }
}

export default defineContentScript({
  matches: ['https://x.com/*', 'https://twitter.com/*'],
  runAt: 'document_start',
  main() {
    let scroller: AutoScroller | null = null;
    let overlay: Overlay | null = null;
    // Captures can finish (even commit a small list) before the scroller exists; keep the last one.
    let lastReply: CaptureReply | undefined;

    window.addEventListener('message', async (ev: MessageEvent) => {
      if (ev.source !== window) return;
      const data = ev.data as Partial<PageCapture> | null;
      if (!data || data.channel !== CHANNEL || typeof data.url !== 'string') return;
      const reply = await send<CaptureReply>({
        type: 'capture',
        url: data.url,
        status: data.status ?? 0,
        body: data.body,
        requestBody: typeof data.requestBody === 'string' ? data.requestBody : undefined,
        rateLimit: rateLimitFrom(data.rateLimit),
      });
      if (!reply?.handled) return;
      lastReply = reply;
      scroller?.onCapture(reply);
    });

    // X's older web client only: the current one has no such link, and its handle comes from the
    // captured `viewerQuery` response instead.
    const reportHandle = (attempt = 0) => {
      const handle = handleFromProfileHref(
        document.querySelector('a[data-testid="AppTabBar_Profile_Link"]')?.getAttribute('href'),
      );
      if (handle) void send({ type: 'owner-handle', handle });
      else if (attempt < 30) setTimeout(() => reportHandle(attempt + 1), 1000);
    };

    const start = async (kind: ListKind, pace: Pace, step?: BridgeReadyReply['step'], skipped?: BridgeReadyReply['skipped']) => {
      overlay = new Overlay(step, kind, skipped);
      scroller = new AutoScroller(kind, {
        onProgress: (p) => overlay?.update(kind, p),
        onWait: (until) => overlay?.waiting(kind, until),
        onReady: () => {
          overlay?.ready();
          void send({ type: 'resume-ready' });
        },
        onResume: () => overlay?.resumed(kind),
        onDone: async (outcome) => {
          scroller = null;
          // Ask first: the panel must say whether another list follows before it says anything final.
          const reply = await send<ScanFinishedReply>({ type: 'scan-finished', kind, outcome });
          const baseline = lastReply?.kind === kind && lastReply.baseline === true;
          overlay?.done(outcome, { kind, next: reply?.next, baseline, checks: reply?.checks, skipped });
        },
      }, PACES[pace]);
      overlay.onPause = (paused) => scroller?.setPaused(paused);
      overlay.onStop = () => scroller?.stop();
      scroller.start(lastReply);
    };

    browser.runtime.onMessage.addListener((msg: unknown) => {
      const done = msg as ChecksDone | null;
      if (done?.type === 'checks-done') overlay?.checksDone(done.rateLimited, done.skipped);
    });

    const init = async () => {
      reportHandle();
      const reply = await send<BridgeReadyReply>({ type: 'bridge-ready', path: location.pathname });
      if (reply?.autoscroll) void start(reply.autoscroll, asPace(reply.pace), reply.step, reply.skipped);
      else if (reply?.checking) {
        overlay = new Overlay();
        overlay.checking(reply.checking);
        overlay.onStop = () => void send({ type: 'stop-checks' });
      }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void init());
    else void init();
  },
});

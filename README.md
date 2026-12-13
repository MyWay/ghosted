<p align="center"><img src="public/icon/128.png" width="96" alt="Ghosted logo"></p>

<h1 align="center">Ghosted</h1>
<p align="center">See who unfollowed you on X. Free, private, and it runs entirely in your browser.</p>

---

## What it does

- Tells you **who unfollowed you**, and who followed you
- Shows who **doesn't follow you back**
- Spots **boomerangs**: people who keep unfollowing and following you again
- A red number on the toolbar icon when someone leaves
- Optional alerts on **Telegram**, **Discord**, or **any webhook** (n8n, Zapier, Slack, Home Assistant…)

No account, no server, no X password. Your data never leaves your computer.

## Install

**Chrome, Edge, Brave**

1. Download `ghosted-chrome.zip` from the Releases page and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the unzipped folder.

**Firefox**

1. Download `ghosted-firefox.xpi` from the Releases page.
2. Open the file in Firefox and click **Add**.

A setup page opens when the install finishes. Follow its three steps.

## How to use

1. Log in to **x.com** in the same browser.
2. Click the Ghosted icon and press **Check now**.
3. Leave the X tab open and visible until it says **Check complete**.

With a few thousand followers, the check may pause partway: see "Why did my check stop and say it is waiting?" below.

The first check records who follows you today. From the next check on, Ghosted shows who
joined; someone who left shows up once two checks in a row miss them. Check once a day; Ghosted reminds you.

Tip: pin Ghosted to your toolbar (puzzle-piece icon → pin) so you can see the red number.

## FAQ

**Why is nothing showing after my first check?**
The first check is the starting point. New followers appear from the second check on, and
unfollows from the third, since an unfollow needs two checks in a row to miss the person.

**Does “unfollowed you” mean I used to follow them?**
No. It means they were in your Followers list, whether or not you followed them back.
“Stopped following you back” means they were still in your Following list when X showed
they no longer followed you. Changes to who *you* follow appear in the Timeline, not in alerts.

**Why was an unfollow reported a check later than it happened?**
X's lists sometimes leave out a few people who still follow you, and they can differ from one
load to the next. So Ghosted only reports someone as gone once two checks in a row miss them;
someone missed once and back on the next check is never reported. If X confirms the relationship
on the other list between checks, the count of misses starts over. Dashboard → Scans shows how
many accounts each check collected ("N of ~M collected"); a few short of your follower count is
normal.

**Why does the check open other people's profiles at the end?**
X's Followers list also leaves out some followers on every load, so missing twice does not prove
they left. Before reporting a follower as gone, the check opens their profile, which says whether
they still follow you. If they do, nothing is reported, and they are checked again after a week if
still missing. It visits up to 15 profiles per check, one at a time with a pause; the rest wait
for your next check, as do all of them if X starts limiting requests or you press Stop. If a profile
gives no answer on two checks, or nobody gets to check it within 3 days, the person is reported
without a check: as "no longer in your followers list (X may be hiding them)" when your list came up
short of your follower count, otherwise as "unfollowed you".

**It says someone unfollowed me, but their profile says they follow me.**
Most likely they unfollowed and followed you again between checks; X's Notifications tab will
show "followed you" from them. Your next check lists them as a new follower again. New-follower
alerts are off by default, so look in the Timeline, or turn them on in Settings.

**Why did my check stop and say it is waiting?**
X only lets a list be read so far in a short time, then refuses more for a while. A long list
does not fit in one go. Ghosted stops scrolling, shows when it will continue, and then finishes the list from where it stopped. While it waits:

- Keep the X tab open and do not reload it. A reload makes X start the list from the top, and the
  check has to start over.
- You can use other tabs. When X allows more, Ghosted sends a notification; click it (or go back to
  the tab) and the check finishes.
- Coming back late is fine, as long as the tab was left open.

If X still refuses after the wait, the check stops and nothing is changed; run it again later.

**Does it check automatically?**
No. It only sees your lists when you run a check, so the browser must be open. You get a daily
reminder.

**Can X ban me for this?**
The risk is low, but not zero. Ghosted never sends its own requests to X; it only reads the lists
and profiles X loads while you (or its auto-scroll) browse them. If X slows you down, Ghosted waits until X
allows more, and stops if that does not help. X's terms restrict automated tools, so use it at your own risk.

**Why isn't it in the Chrome Web Store?**
Ghosted is distributed only through GitHub for now. Chrome shows a "developer mode" warning at
startup for extensions installed this way, and they don't update on their own.

**How do I update?**
Chrome: unzip the new release **into the same folder** (replace the old files), then click the
reload icon on Ghosted in `chrome://extensions`. Loading it from a different folder installs a
separate copy with empty history. Firefox: open the new `.xpi`; your history is kept.

**Is my data safe?**
Everything stays in your browser. See the [privacy policy](docs/PRIVACY.md).

**How do I back up or move my history?**
Dashboard → Settings → **Export**, then **Import** it in the other browser.

---

Ghosted is not affiliated with or endorsed by X Corp.

Developers: see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). Licensed under the [MIT License](LICENSE).

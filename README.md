# MyTube — Watch Videos. Learn Playlists. Stay Focused.

MyTube is a video website with a special **Study Mode**, built for people who
learn by watching video playlists. It keeps the useful parts of watching
videos online and removes everything that breaks your concentration.

> 📚 Developer documentation lives in [TECHNICAL.md](TECHNICAL.md).
> 🚀 Deployment instructions live in [DEPLOY.md](DEPLOY.md).

---

## Why This Project Was Built (The Aim)

Anyone who has tried to learn from a YouTube playlist knows the problem:

- After one video ends, the screen fills with **recommended videos** that
  have nothing to do with your subject.
- Notifications and unrelated content pull you away mid-lesson.
- There is no simple way to know **which lessons you finished**, and when you
  come back tomorrow, you have to remember **where you stopped**.

The result: learners lose focus, study less, and forget their progress.

**MyTube's aim is to turn any video playlist into a calm, step-by-step
course** — one clean screen, one lesson at a time, with your progress always
saved and ready when you return.

---

## Who It Is For

- **Students and self-learners** who follow long tutorial playlists
  (coding, maths, music, cooking, exam prep — anything).
- **Teachers and mentors** who share playlists with their students and want
  them to actually finish them.
- **Viewers** who simply want a clean video site without noise.

---

## How the Project Works (A Simple Walkthrough)

### 1. Study Mode — the heart of MyTube

1. Open the website and go to the **Study** page.
2. **Paste the link of any YouTube playlist** you are learning from.
3. MyTube shows the playlist as a **list of lessons**, numbered in order,
   with each lesson's title.
4. Press play. The video plays in a **clean player with no recommendations,
   no comments, and no suggested videos** — nothing to get distracted by.
5. Use **Previous / Next** to move between lessons, and press
   **"Mark complete"** when you finish a lesson.
6. A **progress bar** shows how far you have come — for example, "7 of 20
   lessons complete (35%)".
7. Closed the site? No problem. Next time you open Study Mode, it
   **remembers where you stopped** and offers to **resume** from that exact
   lesson.
8. Need total silence from the interface too? Turn on **Zen Focus mode** —
   everything fades away except the video.

Your study progress is saved **privately in your own browser on your own
device**. It is not sent anywhere, and no account is needed.

### 2. Watching videos the normal way

Besides Study Mode, MyTube is also a complete video platform:

- A **home feed** and **explore** page with published videos and categories.
- **Search** that finds videos by title and description.
- **Playlists** to organise videos, **Watch Later** to queue them, and
  **History** of what you watched.
- **Subscriptions** to follow creators you like.
- **Comments and likes** on videos.

### 3. For creators

MyTube also lets people publish their own videos:

- **Upload** a video (checked automatically for safety and correct format),
  give it a title and description, and choose whether it is **public or
  private**.
- Manage everything from your **Creator Studio**: your videos, your channel
  page, and your settings.

> **Note about accounts:** in the current version the **sign-in option has
> been switched off**, so the site is used as a distraction-free viewer and
> Study Mode experience. Creator tools (upload, studio, playlists, comments)
> are built and ready, and switch back on the moment accounts are
> re-enabled.

### 4. Keeping the site safe

- Anyone can **report** a video that breaks the rules.
- Reports go to a **moderation queue** where admins review and act on them.
- Private videos stay private — only the owner can watch them.

---

## Features at a Glance

| What you get | What it means for you |
|---|---|
| Focused player | No recommended videos, no notifications, no rabbit holes |
| Playlist → lessons | A YouTube playlist becomes a clear course, lesson by lesson |
| Progress tracking | See exactly how much of the course you have finished |
| Resume | Come back any day and continue from where you stopped |
| Zen Focus mode | Hide everything except the lesson |
| Works instantly | No account needed for Study Mode; opens in any browser |
| Full video platform | Search, playlists, watch later, history, subscriptions |
| Creator tools | Upload videos, manage a channel, public or private videos |
| Safe by design | Reports, moderation, and private-by-default uploads |
| Runs on Cloudflare | Fast global hosting for the site (see [DEPLOY.md](DEPLOY.md)) |

---

## What MyTube Does *Not* Do (Honest Limits)

- It does **not** automatically create subtitles from speech — transcripts
  must be provided as text files when creators want AI-powered study notes.
- The optional **AI helpers** (video summaries, chapter lists, learning
  notes, "ask a question about this video") work only when an AI key is
  configured; everything else works without them.
- There is **no mobile app** — MyTube is a website that works in any modern
  browser, on phones and computers.

---

## Try It in 60 Seconds

1. Open MyTube in your browser.
2. Click **Study**.
3. Copy the link of any YouTube playlist you have been meaning to finish.
4. Paste it in, press play, and learn without distractions.
5. Come back tomorrow — MyTube remembers exactly where you left off.

**That is the whole idea: fewer distractions, clear progress, consistent
learning.**

---

## About the Two Editions

| | Static edition (Cloudflare Pages) | Full edition (Node server) |
|---|---|---|
| **Study Mode** | ✅ Fully working | ✅ Fully working |
| **Videos feed, upload, studio, comments** | ❌ Needs the server | ✅ Working |
| **Cost / effort** | Free hosting, minutes to set up | Needs a Node host + database |

Study Mode was designed to run entirely in your browser on purpose — that is
what makes the free Cloudflare deployment possible. See [DEPLOY.md](DEPLOY.md)
for both paths, and [TECHNICAL.md](TECHNICAL.md) for how the full server works.

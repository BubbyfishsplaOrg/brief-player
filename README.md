# Morning Brief player

A small web app (PWA) that plays the morning brief Claude writes. It holds **no brief data**:
it downloads the newest brief and its audio from a separate **private** repo
(`Bubbyfishspla/morning-brief` by default) with a read-only token that stays on your phone.

- Natural Kokoro voice when the audio is ready, otherwise the iPhone's built-in voice, at four speeds.
  With sections in the brief, one tap jumps to Weather, School, Mail or News. Picks up where you stopped.
- Keeps playing with the screen locked; lock-screen and CarPlay/headphone controls.
- Read-along view that highlights the part being read; tap a part to jump to it.
- Keeps the last brief on the phone, so it still plays with no signal. An old one says so, on the screen and out loud.
- Seven app icons to pick from (Settings › App icon). iOS copies the icon when you add the app,
  so to change it later, pick the new one in Safari, then remove and re-add the app.
- Works with VoiceOver, Switch Control and a keyboard, and follows the iPhone's text size, contrast,
  transparency and motion settings.

## Set up on iPhone (once)

1. In this repo on GitHub: **Settings › General › Danger Zone › Change visibility › Public**.
   This repo is only the app's code; your briefs stay in the private repo.
2. **Settings › Pages**: Source **Deploy from a branch**, branch **main**, folder **/ (root)**, **Save**.
   After a minute the app is at <https://bubbyfishsplaorg.github.io/brief-player/>.
3. Make a token at GitHub **Settings › Developer settings › Personal access tokens ›
   Fine-grained tokens › Generate new token**: Repository access **Only select repositories ›
   morning-brief**; Permissions **Contents: Read-only**; pick an expiration.
4. Open the app link in **Safari**. In the Settings sheet that opens, pick an **App icon**
   (you can Cancel without a token), then tap **Share › Add to Home Screen**.
5. Open **Brief from the Home Screen** (not in Safari; the two keep separate storage), paste the
   token in Settings, tap **Save**.

## Weather alerts

Off until you turn them on in Settings › Weather alerts › Use where I am now. The player then asks
the National Weather Service for active alerts each time it opens, shows them at the top, and says
a new one before the brief. The place is rounded to about a kilometer and stays on the phone.

## Files

| File | What |
|---|---|
| `index.html`, `style.css`, `app.js` | The app |
| `sw.js` | Opens the app from the copy on the phone, then updates that copy as a whole. A new version shows the next time you open the app |
| `manifest*.webmanifest`, `icons/` | Home Screen install, one manifest per icon choice |
| `sample/` | A made-up brief with audio, shown until a token is set |
| `fonts/` | Atkinson Hyperlegible Next and Newsreader, kept here so they work offline (SIL Open Font License) |

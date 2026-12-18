# Conserve Secret Santa 2026

A responsive, static-hosted Secret Santa community page with:
- Public anonymous Dare Wall
- Shared real-time group chat
- Challenge Updates feed
- Unique nickname chosen by each visitor before posting
- Visitors can delete their own dares, updates and chat messages
- Reply threads on every dare and update
- Emoji reactions (🎅 😂 🔥 👏 😱 ❤️) and an emoji picker in every text box
- Team pulse: how many of the team have joined, who is online now and who is away (nicknames only)
- Profile pictures: fun emoji avatars or an uploaded picture
- Nicknames with emojis and spaces (2–20 characters)
- Dare proofs: ✅ Done it! on every dare, plus a Proof Wall tab
- Dare of the Day (most reactions on a dare posted today), Trending dares and Top Santas side panels
- See who reacted to any post (tap 👀)
- Private 1-to-1 messages between nicknames (tap someone in Team pulse, or the 💬 button)
- Voice notes (up to 60 seconds) on dares, updates and replies
- GIFs on dares, updates, the photo wall and replies: search GIPHY (needs a free key) or upload your own GIF up to 1 MB
- Photo wall, plus photos on dares, updates and replies. Each post can have up to 4 photos or GIFs together with a voice note (photos are shrunk in the browser to about 140 KB and stored in the Realtime Database, so no paid Storage plan is needed)

## Important: Firebase is required

GitHub Pages hosts the front end only. Firebase provides anonymous sign-in and the live shared database. The app is not fully live until you complete the setup below.

## 1. Create and configure Firebase

1. Open https://console.firebase.google.com/ and create a project.
2. In Project Overview, add a **Web app** and copy the Firebase config.
3. Open **Authentication → Sign-in method** and enable **Anonymous**.
4. Open **Realtime Database** and create a database. Choose a region near your users.
5. Copy the database URL (it looks like `https://YOUR-PROJECT-default-rtdb.firebaseio.com`).
6. Open `firebase-config.js` and replace every `YOUR_...` placeholder with the values from your Firebase Web App config. Make sure `databaseURL` is the exact URL shown in Firebase.
7. In Realtime Database → Rules, paste the contents of `database.rules.json` and click **Publish**.

The included rules require Firebase anonymous authentication and:
- make every nickname unique (case-insensitive), so nobody can post under someone else's nickname
- allow signed-in visitors to read the public feeds and create new posts/messages under their own nickname
- allow each visitor to delete **only their own** posts and messages; editing is not allowed

**If you already published the old rules, paste the new `database.rules.json` again and click Publish.** Without it, nicknames and deleting will fail with "Permission denied".

## Optional: turn on GIF search

1. Go to https://developers.giphy.com/dashboard/ and sign up (free).
2. Click **Create an API Key**, choose **API** (not SDK), name it "Conserve Secret Santa" and accept the terms.
3. Copy the key and paste it into `firebase-config.js` between the quotes of `giphyKey`.
4. Upload `firebase-config.js` to GitHub again.

Free GIPHY keys allow about 100 searches per hour for the whole site, so the picker caches results. Without a key, people can still upload their own GIFs.

## 2. Publish with GitHub Pages

1. Create a new GitHub repository, for example `secret-santa-2026`.
2. Upload all files and folders from this ZIP to the repository root (not the ZIP itself).
3. Go to **Settings → Pages**.
4. Under Build and deployment, choose **Deploy from a branch**.
5. Select branch `main` and folder `/ (root)`, then Save.
6. Wait for GitHub Pages to publish. Your site URL will appear in the Pages section.

## 3. Test before sharing

- Open the published URL in two different browsers or devices.
- Send a dare from one device and confirm it appears on the other.
- Send a chat message and confirm it appears live.
- Test on mobile.
- Keep the Firebase project config public in the front end; this is normal for Firebase web apps. The **Realtime Database security rules** are what protect the database.

## Privacy and safety notes

- Other participants see only your chosen nickname, not your name or email.
- Your nickname and your ability to delete your posts are tied to your browser. If you clear site data, use private browsing or switch devices, you'll get a new identity, have to pick a new nickname, and won't be able to delete your older posts (the project owner still can, from the Firebase console).
- This is **pseudonymous, not perfectly anonymous**: Firebase can record technical information, and the project owner can inspect database records and Firebase logs.
- Everyone with the page link can see the public wall, chat and updates after joining anonymously.
- Do not post personal information, confidential office details, bullying, sexual content, dangerous dares or anything that could embarrass someone.
- This version has no admin dashboard, report button, automatic profanity filter or rate limiting. Visitors can delete their own posts, but the project owner should still monitor the Firebase database and remove inappropriate records from the Firebase console.
- The reaction button is a visual placeholder in this starter version.
- Photos use Realtime Database space: the free Spark plan gives 1 GB stored and 10 GB downloaded per month, which is plenty for an office event, but check Usage in the Firebase console if hundreds of photos are posted. Firebase's free-tier quotas and limits can change. Check Firebase pricing and usage before a large event.

## Team pulse

The panel above the tabs shows how many people have created a nickname, out of `teamSize` in `firebase-config.js` (65 by default). It is only a display number: anyone with the link can still join. "Online" means the page is open and visible; "Away" means it is open in a background tab. If someone uses two browsers or devices, each one counts as a separate person.

The free Spark plan allows 100 people connected at the same time, which covers a 65-person team.

## Private messages

Tap a nickname in the Team pulse panel, or the 💬 button at the bottom right, to chat privately. The database rules only let the two people in a conversation read it. Note that you, as the Firebase project owner, can still see all data (including private messages) in the Firebase console, as with every other post.

## Troubleshooting

**“Firebase setup required”** — `firebase-config.js` still contains placeholders or the database URL is incorrect.

**Anonymous sign-in fails** — Enable Anonymous under Firebase Authentication → Sign-in method.

**Permission denied** — Publish the supplied `database.rules.json` rules to Realtime Database. If it happens when saving a nickname, that nickname is already taken.

**Page is blank or imports fail** — Open the site through GitHub Pages or a local static web server. ES module imports generally do not work when opening `index.html` directly as a `file://` URL.

## Project files

- `index.html` — page structure
- `styles.css` — responsive Christmas-themed styling
- `app.js` — Firebase authentication, real-time feeds and form handling
- `firebase-config.js` — your Firebase web app settings
- `database.rules.json` — Realtime Database security rules

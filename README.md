# SITE CRM Chat

A WhatsApp-style team chat for SITE CRM: one-to-one and group chats, documents and photos, voice notes with a written transcript, threads, @mentions, chat export as PDF, and scheduled daily messages with a WordPad-style editor. It runs in the browser and as an Android app.

To see what every page does, open the guide and video in [`walkthrough/`](walkthrough):

- `walkthrough/SITE-CRM-Chat-guide.html`: screenshots and an explanation of every page (open it in a browser)
- `walkthrough/SITE-CRM-Chat-walkthrough.mp4`: a 9-minute video with voice-over

The same information as this README, plus every feature and the iOS steps, is in a printable PDF: [`docs/SITE-CRM-Chat-Documentation.pdf`](docs/SITE-CRM-Chat-Documentation.pdf).

---

## How it fits together

The project has two parts, and **both must be running** for the app to work:

| Part | Folder | What it is |
|---|---|---|
| **Backend** | `backend/` | A Node.js server (`server.js`). It checks logins and stores users, groups, messages, files and schedules. |
| **App** | `src/` | The screens (Ionic + Angular). It runs in the browser with `ionic serve`, or on a phone as the Android app. |

The backend listens on two ports:

| Port | Used for |
|---|---|
| **3001** | The REST API: login, signup, users, groups, messages, file uploads, schedules |
| **3000** | Live chat over Socket.IO: new messages straight away, "typing…", "recording…", read ticks |

If the backend is not running, the login page shows errors: every `login` and `socket.io` request in the browser's Network tab turns red.

### Where data is kept

- `db.json` (in the project folder): users, groups, messages and schedules. The backend reads and writes it on every request.
- `backend/uploads/`: files people send (documents, photos, voice notes).

Neither is in git, because they hold real users, passwords and messages. On a fresh copy the backend creates `db.json` from `db.example.json` the first time it starts.

---

## What you need

- **Node.js** 22.22 or newer, or 24.15 or newer (built and tested with Node 24), which includes npm
- **Ionic CLI**: `npm install -g @ionic/cli`
- For the Android app only: **Android Studio** (it includes the Android SDK and a JDK 21)

---

## First-time setup

Open a terminal in the project folder and install the packages for both parts:

```powershell
cd F:\example\CRMChat
npm install
cd backend
npm install
```

If you get this from git:

```
fatal: detected dubious ownership in repository at 'F:/example/CRMChat'
```

the drive belongs to another Windows account. Allow the folder once:

```powershell
git config --global --add safe.directory F:/example/CRMChat
```

---

## Run it every day

You need **two terminals**, and both stay open while you use the app.

**Terminal 1: the backend**

```powershell
cd F:\example\CRMChat\backend
npm start
```

`npm start` runs `node server.js`. Press **Ctrl + C** to stop it.

**Terminal 2: the app in the browser**

```powershell
cd F:\example\CRMChat
ionic serve
```

The browser opens the app (by default at http://localhost:8100). Log in with one of the accounts below.

If `npm start` stops with **`EADDRINUSE`** (port 3000 or 3001 already in use), a backend is already running, maybe in another terminal. Use that one, or close it first.

---

## Login accounts

The accounts are the users in `db.json`.

- **Your own computer:** use the email and password stored in your `db.json`.
- **A fresh copy from GitHub:** the users come from `db.example.json`, and every password is **`change-me`**. For example: `admin@crmchat.com` / `change-me`.

New people can also create an account with **Sign up** on the login page.

To change a password, edit the user's `password` in `db.json` while the backend is stopped, then start it again.

> Passwords are stored as plain text in `db.json`. Keep this file private, and do not commit it.

---

## Android app

The phone cannot reach `localhost` on your PC, so the app needs your PC's network address.

1. Find the address: run `ipconfig` and copy the **IPv4 Address** (for example `192.168.0.110`).
2. Put it in **both** `src/environments/environment.ts` and `src/environments/environment.prod.ts`:
   ```ts
   serverHost: '192.168.0.110',
   ```
3. Build the app and copy it into the Android project:
   ```powershell
   cd F:\example\CRMChat
   npx ng build
   npx cap sync android
   ```
4. Then either:
   - open it in Android Studio with `npx cap open android` and press **Run**, or
   - build the APK from the terminal:
     ```powershell
     cd android
     .\gradlew assembleDebug
     ```
     The APK is saved at `android\app\build\outputs\apk\debug\app-debug.apk`. Copy it to the phone and install it.

The phone and the PC must be on the **same Wi-Fi or office network**, and the backend must be running on the PC. If Windows Firewall asks, allow Node.js on private networks.

On the Android emulator the PC's address is `10.0.2.2`.

Repeat steps 3 and 4 after every code change.

---

## Project layout

```
CRMChat/
├─ backend/
│  ├─ server.js            the backend (REST API on 3001, Socket.IO on 3000)
│  └─ uploads/             files people send (not in git)
├─ src/app/
│  ├─ pages/login, signup  sign-in screens
│  ├─ pages/chat-list      the chat list and the scheduler outside a chat
│  ├─ pages/chat-room      the chat itself: messages, voice notes, threads,
│  │                       group info, PDF export, scheduler
│  ├─ services/            talking to the backend (chat.service.ts, auth.service.ts,
│  │                       api.config.ts), formatting, safe rich text
│  └─ icons.ts             every icon the app uses must be registered here
├─ src/environments/       serverHost for the phone app
├─ android/                the Android project (Capacitor)
├─ walkthrough/            the user guide, video and screenshots
├─ db.json                 your data (not in git)
└─ db.example.json         starting data for a fresh copy
```

## Backend API (port 3001)

| Method | Path | What it does |
|---|---|---|
| POST | `/login` | Sign in with `{ email, password }` |
| GET / POST | `/users` | List users / sign up a new user |
| POST | `/groups` | Create a group |
| GET | `/groups/:id` | A group with its members |
| GET / POST | `/messages` | Messages of a chat / send a message |
| DELETE | `/messages/:id` | Delete a message |
| GET | `/messages/export` | Messages for the PDF export (date range) |
| GET | `/rooms/summary` | Last message and unread count for the chat list |
| POST | `/upload` | Upload a file (up to 25 MB) |
| GET / POST | `/schedules` | List / create scheduled messages |
| PATCH / DELETE | `/schedules/:id` | Change / delete a scheduled message |

---

## Common problems

| What you see | Why | What to do |
|---|---|---|
| Login fails; red `login` and `socket.io` requests | The backend is not running | Start it: `cd backend` then `npm start` |
| `EADDRINUSE` when starting the backend | A backend is already running | Use that one, or stop it first |
| The Android app cannot log in | Wrong `serverHost`, a different network, or the firewall | Check steps 1–2 under "Android app" and that the backend runs |
| `Invalid email or password` | The account or password is not in `db.json` | Check `db.json`; a fresh copy uses `change-me` |
| Git says "dubious ownership" | The drive belongs to another Windows user | Run the `safe.directory` command above |

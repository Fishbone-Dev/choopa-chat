<p align="center">
  <img src="build/icon.png" alt="Choopa Chat logo" width="160">
</p>

<h1 align="center">Choopa Chat</h1>

<p align="center">Voice calls, screen sharing and messages for a small group of friends.</p>

Up to 6 people per call.
Calls are peer-to-peer: audio and video go directly between PCs. One PC (the host) runs a small
server that introduces people, rings them and stores messages.

<p align="center">
  <img src="docs/screenshot.png" alt="Choopa Chat: friends list and a conversation" width="900">
</p>

## Install
Downloads are on the **[latest release](https://github.com/Fishbone-Dev/choopa-chat/releases/latest)**
(older versions: [all releases](https://github.com/Fishbone-Dev/choopa-chat/releases)).

**Windows**
1. Download `ChoopaChat-x.y.z-Windows-installer.exe` from the
   [latest release](https://github.com/Fishbone-Dev/choopa-chat/releases/latest).
2. Run it. Windows may say "Windows protected your PC" because the app isn't signed: click
   **More info → Run anyway**.
3. Choopa Chat opens when it's installed and is in the Start menu from then on.

Rather not install? `ChoopaChat-x.y.z-Windows-portable.exe` runs as it is. It takes the host's small
updates, but needs a new download when a full installer comes out.

**Linux**
1. Download `ChoopaChat-x.y.z-x86_64.AppImage` from the
   [latest release](https://github.com/Fishbone-Dev/choopa-chat/releases/latest).
2. Install FUSE 2 if you don't have it: `sudo apt install libfuse2` (Debian, older Ubuntu),
   `sudo apt install libfuse2t64` (Ubuntu 24.04+), `sudo dnf install fuse-libs` (Fedora),
   `sudo pacman -S fuse2` (Arch).
3. Make it executable and run it:
   ```
   chmod +x ChoopaChat-*-x86_64.AppImage
   ./ChoopaChat-*-x86_64.AppImage
   ```
   Or right-click it in your file manager → Properties → allow running as a program, then
   double-click it.

On first start, type your name, pick **Join a server** and enter the host's address (see
[Setting up](#setting-up-once)).

## Run / build
Needs Node.js 20+ and npm. Run `make` to list everything; the usual ones:
```
make run        # start from source
make test       # run the tests (~3 min; on a hidden screen, silently)
make windows    # → dist/ChoopaChat-Setup-x.y.z.exe and the portable exe
make install    # build the AppImage and add Choopa Chat to the app menu
```

## Setting up (once)
**Host (the PC that is always on):**
1. Make a free DuckDNS name at https://www.duckdns.org (e.g. `choopa.duckdns.org`), or use your
   public IP if it doesn't change.
2. Forward port **47800, TCP and UDP**, on your router to this PC, and allow it in the PC's firewall.
3. Open Choopa Chat, pick **Host on this PC** and enter that DuckDNS name or IP. To keep a DuckDNS
   name pointing at your home IP, add its token in Settings → Connection.

**Friends:** install, type a name, pick **Join a server** and enter the host's DuckDNS name or IP.
The host gets a popup "X wants to join" with a code; the friend's screen shows the same code.
Click **Let them in** and they're in for good.

To skip typing the address, build it into your own copy: create `src/config.local.json` with
`{ "server": "choopa.duckdns.org", "port": 47800 }` before building (git ignores this file).

The host's PC has to be on (Choopa Chat open or in the tray) for anyone to message or call.

## Using it
- **Friends list** (left): who's online, offline or in a call. Click someone to message them; the
  phone button calls them, invites them into your call, or asks to join the call they're in.
- **Group chat** (top of the list): one conversation with everyone. People who join the group
  later only see messages sent after they arrive. The bell on its row mutes it: no sounds or
  notifications, just a grey unread count. Type **@** to tag someone (pick from the list); a tag
  always notifies them, even if they've muted the group chat.
- **Calls:** the other person's app rings (even from the tray). Decline or let it ring out and the
  caller is told. To join a call that's going on, you ask: anyone in it can let you in or decline
  (6 people max). Being called or invited lets you straight in.
- **Missed calls** stay at the top of the friends list and in the conversation until you open it,
  call back or dismiss them.
- **Messages:** pictures, GIFs, videos and any file up to 100 MB. Use the + button, paste, or drag
  files in. 😀 opens the emoji picker (shift-click picks several).
- **Reactions:** point at a message and press the smiley, or right-click → Add reaction. Click a
  reaction under a message to add or take back yours; point at it to see who reacted.
- **Replies:** point at a message and press the arrow, or right-click → Reply (Esc cancels). The
  reply shows a quote of the original; click it to jump there. In the group chat, a reply to you
  notifies you like a tag does.
- **Editing:** the pencil on your own message, right-click → Edit message, or ↑ in an empty message
  box for your last one. Enter saves, Esc cancels; others see "(edited)".
- **Typing:** "Alex is typing…" shows above the message box. Opening a conversation with unread
  messages shows a red **New** line above the first one.
- **Right-click** for copy / paste, copying or saving pictures, and deleting your own messages
  (deleted for both people, along with any attached file).
- **Hide the side panels** with the button at their top corner; point at that edge of the window
  to slide them back out.
- **Sharing your screen:** your own preview only plays while Choopa Chat is the focused window, so
  a shared game doesn't show up twice. Hover it → the eye button hides it for good.
- **Updates:** the host updates their own app, then Settings → Connection → **Send out x.y.z**.
  That sends only the app's own code (about 1 MB) to everyone, on Windows and Linux. When a new
  version changes Electron (the part underneath), the host sends the full installer instead:
  **Installer…** and pick `dist/ChoopaChat-Setup-x.y.z.exe` (or a `.AppImage`). Everyone else gets a
  Download button; the app checks the download is really from the host's server, then waits for
  "Restart now" (in a call it says "Leave call & restart"). Quitting the app installs it too. If a
  small update ever fails to start, the app goes back to the version it had.
- Closing the window keeps the app in the tray so friends can still reach you (Settings → App).

## Privacy
- **Audio and video:** encrypted by WebRTC (DTLS-SRTP), straight between PCs.
- **Connection to the server:** each app has its own key; the connection is encrypted and both
  sides prove who they are. Apps remember the server's key and refuse to connect if it changes.
- **Direct messages, the group chat, their files and reactions:** end-to-end encrypted. Only the
  people in the conversation can read them. The host's server stores them so they arrive when
  you're back online, but can't read them.
- **Call chat and call signaling** go through the host's server (encrypted on the wire), and
  aren't stored.
- **No outside services:** the host's server also does STUN (finding a direct path through home
  routers), so calls don't touch Google, Cloudflare or anyone else. The only outside service is
  DuckDNS, which keeps the host's name pointing at its IP.
- **Log file:** each app keeps a small log of what it did (connecting, calls, sharing, updates,
  errors), never message text. It stays on your PC unless you press Settings → "Send my log to
  the host", which sends it to the host as an encrypted DM attachment.

## System audio when sharing
- **Windows:** sharing a window sends only that program's sound; sharing a whole screen sends all your sound except Choopa Chat's own (both need Windows 10 22H2 or newer). On older Windows the app shows a warning: others could then hear an echo of themselves.
- **Linux (PipeWire):** the share dialog's **Sound** list shows the apps making sound right now. Pick one (say, Firefox) and only its sound is sent, including sounds it starts later; everything else stays private. "Everything (not the call)" sends all your sound except the call. Nothing about your sound setup changes: you hear everything as usual, where you always do.

## Volume
Each person in the call list has their own volume slider (0–200%; the amber part is boost) and a speaker button that mutes them just for you. A shared screen with audio has its own slider on the video.

## Mic settings (⚙)
- **Noise suppression:** Off · Standard (Chromium's built-in filter) · Strong (RNNoise AI) · Max (GTCRN AI, more CPU)
- **Input floor:** a noise gate. Sound quieter than the line isn't sent. The meter turns green when your voice gets through. Drag it all the way left to turn it off.
- **Automatic gain:** evens out your volume. Turn it off if the input floor keeps flickering.

## Shortcuts
`Ctrl+Shift+M` mute · `Ctrl+Shift+D` deafen · Enter sends, Shift+Enter adds a line · double-click a screen for fullscreen · the focus button hides the side panel and chat (Esc exits) · double-click a volume slider to reset it to 100%

## License
GPL-3.0. See [LICENSE](LICENSE). The noise-suppression worklets in `src/renderer/vendor/` come from
[@sapphi-red/web-noise-suppressor](https://github.com/sapphi-red/web-noise-suppressor) and keep their own license.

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
  later only see messages sent after they arrive.
- **Calls:** the other person's app rings (even from the tray). Decline or let it ring out and the
  caller is told. To join a call that's going on, you ask: anyone in it can let you in or decline
  (6 people max). Being called or invited lets you straight in.
- **Missed calls** stay at the top of the friends list and in the conversation until you open it,
  call back or dismiss them.
- **Messages:** pictures, GIFs, videos and any file up to 100 MB. Use the + button, paste, or drag
  files in. 😀 opens the emoji picker (shift-click picks several).
- **Reactions:** point at a message and press the smiley, or right-click → Add reaction. Click a
  reaction under a message to add or take back yours; point at it to see who reacted.
- **Right-click** for copy / paste, copying or saving pictures, and deleting your own messages
  (deleted for both people, along with any attached file).
- **Hide the side panels** with the button at their top corner; point at that edge of the window
  to slide them back out.
- **Sharing your screen:** your own preview only plays while Choopa Chat is the focused window, so
  a shared game doesn't show up twice. Hover it → the eye button hides it for good.
- **Updates:** the host builds a new version (`npm run dist:win`), then Settings → Connection →
  "Send out a new version…" and picks `dist/ChoopaChat-Setup-x.y.z.exe`. Everyone else gets a
  Download button; the app checks the download is really from the host's server, then waits for
  "Restart now" (in a call it says "Leave call & restart"). Quitting the app installs it too. (Only the installed
  app updates itself; the portable exe just shows a notice.)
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

## System audio when sharing
- **Windows:** captures system audio without Choopa Chat's own sound (needs Windows 10 22H2 or newer). On older Windows the app shows a warning: others could then hear an echo of themselves.
- **Linux (PipeWire):** while you share, Choopa Chat creates a virtual output "Choopa-Share" and makes it the default. Other apps play into it, and you still hear them through a loopback. Call audio goes straight to your real speakers, so it isn't captured. Everything is restored when sharing stops.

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

# Argus on your phone

The page is an installable web app: it can sit on your phone's home screen,
open full screen like an app, and show Now, For you, Workers and the
Professional agents view with thumb-sized controls. Your phone reaches it
through **Tailscale**, inside your own tailnet only. Nothing is opened to the
internet and the monitor still listens on `127.0.0.1` only.

This page is the owner's checklist. Everything below is something **you** do;
nothing here was run while the feature was built (Tailscale was not touched).
Names in the examples (`studio.example-tailnet.ts.net`, `owner@example.com`)
are invented: use your own.

## How it works

```
phone  --(WireGuard, your tailnet)-->  tailscale serve on the computer  --(http, 127.0.0.1)-->  the server
        https://studio.example-tailnet.ts.net                              127.0.0.1:<remote port>
```

`<remote port>` is `access.tailnet_port`, a listener of its own. The desktop
page keeps the main port. A phone may only read and answer task questions;
[../REMOTE.md](../REMOTE.md) lists every route and its rule.

- `tailscale serve` terminates HTTPS with a certificate for the computer's
  `.ts.net` name and forwards each request to the monitor on `127.0.0.1`.
  It adds the identity of the person on the phone as headers
  (`Tailscale-User-Login`, ...). Only devices of your tailnet can reach it.
  (`tailscale funnel` would put it on the public internet: **never use
  `funnel` for this**. The monitor refuses a request that carries no identity,
  so a funnelled page would only answer errors, but do not try it.)
- With `access.tailnet` **on**, the remote listener accepts a forwarded request only
  when (1) it is for the exact host you configured, (2) it carries exactly one
  `Tailscale-User-Login` and that login is in `access.tailnet_logins`, (3) any
  `Origin` is the served `https://<host>`, and (4) the usual rules hold:
  same-origin fetch metadata, and for every owner action (answer a question,
  the board and queue buttons, ...) an `Origin` of the served page and the
  per-run token. Anything else is refused: `421` for a wrong host, `403` for a
  missing or wrong identity, token, origin or site.
- With `access.tailnet` **off** (the default), a request that carries any
  `Tailscale-*`, `X-Forwarded-*` or `Forwarded` header is refused even when it
  names the loopback host: the monitor does not guess what a proxy meant.
  Requests typed or opened on this computer (`http://127.0.0.1:<port>`, no such
  header) work in both modes exactly as before.

## Steps

### 1. On the phone

1. Install the Tailscale app (App Store or Play Store) and sign in with the
   **same account** (login) as your computer's tailnet.
2. Turn it on (the VPN switch). Keep it on when you want the monitor.

### 2. On the computer: HTTPS for the tailnet (once)

In the Tailscale admin console (Settings, DNS) make sure **MagicDNS** and
**HTTPS Certificates** are enabled for the tailnet. Note the computer's full
name (`studio.example-tailnet.ts.net`): `tailscale status` shows the short
name and the admin console shows the tailnet's domain.

### 3. Tell the monitor (the configuration lines)

Add to the monitor's configuration file (see
[CONFIGURATION.md](../CONFIGURATION.md#access)):

```json
"access": {
  "tailnet": true,
  "tailnet_logins": ["owner@example.com"],
  "tailnet_host": "studio.example-tailnet.ts.net",
  "tailnet_port": 7843
}
```

- `tailnet_port`: the local port of the remote listener (not the main port).
  `agent-monitor serve -tailnet-port 7843` sets it from the command line.

- `tailnet_logins`: the Tailscale logins that may open the page (your own;
  add a second person only if you want them to be able to answer for you).
  A login is the address you sign in to Tailscale with. Devices tagged with
  an ACL tag have no personal login and are refused.
- `tailnet_host`: the exact name the page is served under, lower case, no
  `https://`, no port. `tailscale serve status` prints it in the URL.

Restart the monitor (a change of `access` needs a restart; the monitor says so
and prints "Remote access is on: ..." at start). The configuration is
refused at start when the mode is on and either line is missing.

### 4. Serve it inside the tailnet

Run, once, with the **remote** port (the monitor prints it at start; never the
main port, which would not accept the request):

```sh
tailscale serve --bg http://127.0.0.1:<remote port>
tailscale serve status        # shows https://studio.example-tailnet.ts.net  -> http://127.0.0.1:<remote port>
```

To start the monitor at login with these settings:
`agent-monitor service install -config /path/to/config.json -port 7842 -tailnet-port 7843`
(`agent-monitor service show` prints what the installed service uses).

`tailscale serve` (not `funnel`) keeps it private to the tailnet. It serves
on the default HTTPS port 443, which is what `tailnet_host` (no port)
assumes; the command's exact flags differ between Tailscale versions, so read
`tailscale serve --help` of yours. `--bg` keeps it running after the terminal
closes.

### 5. Open it and add it to the home screen

1. On the phone open `https://studio.example-tailnet.ts.net` in
   - **iPhone**: Safari. Share, **Add to Home Screen**, Add.
   - **Android**: Chrome. Menu (three dots), **Install app** (or **Add to
     Home screen**).
2. Open it from the new icon: it opens full screen, with the top bar's colour
   in the status bar (light or dark with the theme you chose in Settings).

You can also just use it in the browser tab; installing is optional.

### What the phone gets

- **Now**, **For you**, **Workers** and **Agents** (Slimes and Professional)
  with 44 px controls, nothing wider than the screen, the notch and the
  home bar respected.
- **For you** one-handed: tap an option (a whole row), then the full-width
  **Answer** button at the bottom of the card.
- **Refresh**: pull the top of a tab down and let go, or tap **Refresh** in
  its header. The pages also refresh by themselves while they are open.
- **No cache of the data**: the app has no service worker, so what you see is
  read live (an offline phone shows the browser's own "no connection" page, not
  old numbers). Only the app's own icon and files may be kept by the browser's
  normal HTTP cache.

### What the phone can do

Everything the page can do on the computer, with the same checks: the phone
is you. That includes the owner actions the configuration enables (answering
questions, the board and queue buttons, and, if the containers section is on,
starting and stopping containers). If you do not want the phone to be able to
do something, switch that part off in the configuration (for example
`containers.enabled: false`, or leave `board.command` / `suites.command` out).

### Limits of this protection (read once)

- The identity header can only be believed because the monitor is reachable
  **only** through `127.0.0.1`: the listener never leaves the loopback address
  and the monitor additionally demands the exact `tailnet_host`. A program
  running on the same computer (as any user) could write the same headers by
  hand, but such a program can already read the monitor's page and the
  per-run token on `127.0.0.1` without them; the mode gives it nothing new.
- Tailscale's own access rules (ACLs) decide who can reach the computer in the
  first place. If other people share your tailnet, restrict who may connect to
  this computer's port 443, and keep `tailnet_logins` to yourself.
- Anyone who can unlock your phone while the app is open can answer for you.
  Use the phone's lock screen.

### 6. Turn it off

- Stop serving: `tailscale serve --https=443 off` (or `tailscale serve reset`
  to remove all of it), and check with `tailscale serve status`.
- Optionally set `"tailnet": false` (or delete the `access` section) and
  restart the monitor. With the mode off, any forwarded request is refused
  even if `tailscale serve` were still running.
- Delete the icon from the phone's home screen (long press, Remove).

## For developers

- `internal/server/security.go`: `Tailnet`, `forwarded`, `tailnetCheck`;
  tests in `internal/server/tailnet_test.go` (one per refusal) and
  `internal/config/access_test.go`.
- The app: `web/manifest.webmanifest`, `web/icons/` (drawn from the logo slime
  by `node scripts/make-icons.mjs`), the install meta in `web/index.html`,
  `web/app/mobile.css` (safe areas, the 44 px rule, the pull-down pill),
  `web/app/pull-refresh.js`, the status-bar colour in `web/app/appearance.js`
  (`syncThemeColor`) and `data-standalone` in `web/app/theme-boot.js`.
- Tests: `cmd/agent-monitor/main_mobile_test.go` (manifest, icons, colours
  equal the tokens, meta, no service worker) and the browser check
  `node test/browser/mobile.mjs [--out DIR]`, which also sends crafted
  requests (a served Host and Tailscale identity headers) to a copy of the
  program with the mode on: **a stand-in for `tailscale serve`, which is not
  involved in any test**.
- iOS shows white status-bar text in an installed app whatever the page is
  (`black-translucent` is the only style that lets the page reach the top), so
  in the light theme, in the installed app only, the strip behind the status
  bar stays dark (`--status-strip`, `html[data-standalone]`).

# Notices for the desktop app

The desktop app (the module in this folder) is built with MyGo and links the
modules below. The server uses none of them (it uses the
Go standard library only). Go itself, which
[../THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md) covers, and the system
web view (WebKit) are not listed.

| Module | Version | Licence | Text, in the module's source |
| --- | --- | --- | --- |
| github.com/egoist/mygo | v1.0.0-beta.19 | MIT | `LICENSE` |
| github.com/ebitengine/purego | v0.11.3 | Apache-2.0 | `LICENSE` |
| golang.org/x/text | v0.43.0 | BSD-3-Clause | `LICENSE`, `PATENTS` |

The list is what `go version -m` says of the built app
(`build/argus.noindex/Argus.app/Contents/MacOS/Argus`); the licence is
that of the files named. The licences require their copyright and permission
notices to go with copies of the software; the full texts are in each module's
source (`go mod download` fetches them) and are not repeated here.

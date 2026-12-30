# Third-party notices

The program is written against the Go standard library only, and the web
interface is plain HTML, CSS and JavaScript written for this project, with
all art (the slime mascots, their items and the icons) drawn for it as
SVG; the page uses the system's own fonts.

One feature carries copies of published libraries: the PR previews'
"Render like GitHub" mode embeds mermaid 12.4.1 (diagrams; MIT, with the
libraries its bundle contains), KaTeX 0.19.1 with its fonts (math; MIT)
and the gemoji emoji list 8.1.0 (MIT). They are never fetched from
anywhere. Their sources, checksums and licence texts are in
[docs/THIRD-PARTY.md](docs/THIRD-PARTY.md), which belongs with every copy
of the program.

The PR previews section is styled after GitHub's public look (colours and
spacing of its markdown and diff views); its stylesheet is this project's
own and no GitHub code or stylesheet is included.

The desktop app, a module of its own in `app/`, links further libraries,
listed in [app/NOTICES.md](app/NOTICES.md).

All art in the repository (the slime, its faces, the icons and the
items of the built-in theme packs in `themes/`) is drawn for this project
as SVG, from scratch; nothing of anyone else's is included, traced or
copied.

With local clones configured for the PR previews (`prDrafts.repos`), the
program runs the git installed on the computer to read them; no part of
git is included in the program.

The optional weather mood, when switched on, asks the free Open-Meteo
service (https://open-meteo.com/) for the current weather; no part of that
service is included in the program.

## The Go standard library and runtime

A built binary contains the Go runtime and standard library, which are
distributed under this license:

```
Copyright 2009 The Go Authors.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * Neither the name of Google LLC nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Tools used only for development

The headless browser checks (`test/browser/*.mjs`) run with Node.js and Chrome,
which are not part of the program and are not distributed with it.

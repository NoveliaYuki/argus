# Libraries included from others

The program is written against the Go standard library only, and its web
interface is this project's own plain HTML, CSS and JavaScript. One
feature needs more: the PR previews' GitHub rendering draws
diagrams and math the way GitHub does, and spells emoji shortcodes with
GitHub's own table. For that the program carries its own, unchanged copies
of three published libraries. They are embedded in the binary, used only
on this computer, never fetched from anywhere, and loaded into the page
only when a description needs them (see "PR previews" in
[ARCHITECTURE.md](ARCHITECTURE.md)).

| Library | Version | Where it is | What for | Licence |
| --- | --- | --- | --- | --- |
| mermaid | 12.4.1 | `internal/prdrafts/thirdparty/mermaid/mermaid.min.js` | diagrams, drawn inside a sandboxed frame | MIT (bundles more, see below) |
| KaTeX | 0.19.1 | `web/vendor/katex/` (`katex.min.js`, `katex.min.css`, the `.woff2` fonts) | math | MIT |
| gemoji (data) | 8.1.0 | `internal/prdrafts/gemoji.tsv` (shortcode and emoji, one per line) | emoji shortcodes | MIT |

Where they come from (the npm registry's published packages; the
checksums are those of the downloaded package files and match the
registry's own `integrity` values):

| Package | Source | SHA-512 (integrity) | SHA-256 |
| --- | --- | --- | --- |
| mermaid 12.4.1 | https://registry.npmjs.org/mermaid/-/mermaid-12.4.1.tgz | `sha512-8uCLCSeow+N6CrNzAB54lbNFipC1DOPXZeOTeSlfvJaNUohg0A9eebmJNxs4Ik/OyEDqmF2thvyCzkwkmNnTtg==` | `451500a73f3f24f6c973ba489dd12cdefa393511d14c3425037b5ba022a34dd6` |
| katex 0.19.1 | https://registry.npmjs.org/katex/-/katex-0.19.1.tgz | `sha512-jG8uKntjSEcm2EpQOh0XturpPuuC9r3Sq5HLHdsFdWZT27E672SF19QEi+of0/YeOy15lDgRhKvr5614uRrEfA==` | `24da5a599eb2fcede2e270b99a6ff48bca816beecc95feeb84e8cccbd1bb34fd` |
| gemoji 8.1.0 | https://registry.npmjs.org/gemoji/-/gemoji-8.1.0.tgz | `sha512-HA4Gx59dw2+tn+UAa7XEV4ufUKI4fH1KgcbenVA9YKSj1QJTT0xh5Mwv5HMFNN3l2OtUe3ZIfuRwSyZS5pLIWw==` | `8b636784d94d4983b0c74e0713dd94b805e768888c06bb90e3c330365ec5acba` |

The files are the packages' `dist/mermaid.min.js`, `dist/katex.min.js`,
`dist/katex.min.css` and `dist/fonts/*.woff2`, copied byte for byte (the
style sheet also names `.woff` and `.ttf` fonts, which every browser that
reads `.woff2` never asks for, so they are left out). `gemoji.tsv` holds
the shortcode names and emoji of gemoji's list (its `names` and `emoji`
fields), nothing else, written out once as `name<TAB>emoji` lines.

To update one, download the package from the registry, compare its
`integrity` value, copy the same files over, update the table above, and
run `make check` and `make browser-check` (`test/browser/prrender.mjs`
draws one diagram of every kind the bundled mermaid supports; a new kind
belongs in its list).

## What the mermaid bundle contains

`mermaid.min.js` is mermaid's own single-file build. Besides mermaid
(MIT) it contains mermaid's direct dependencies below, and in turn their
own dependencies (for example the d3 modules), each under its own
licence; the licence comments of the bundled code are kept inside the
file, and every source is published on the npm registry under these
names. The licences are those the registry records for each package
(khroma records none; its package's own licence file says MIT):

| Component | Licence |
| --- | --- |
| d3 (and its d3-* modules) | ISC |
| d3-sankey | BSD-3-Clause |
| dagre-d3-es | MIT |
| DOMPurify | MPL-2.0 or Apache-2.0 |
| cytoscape, cytoscape-cose-bilkent, cytoscape-fcose | MIT |
| elkjs | EPL-2.0 or GPL-3.0-or-later |
| KaTeX (for math inside diagrams) | MIT |
| marked | MIT |
| roughjs | MIT |
| stylis | MIT |
| khroma | MIT |
| dayjs | MIT |
| lodash-es, es-toolkit | MIT |
| chevrotain | Apache-2.0 |
| langium, @mermaid-js/parser | MIT |
| @braintree/sanitize-url, @iconify/utils, @upsetjs/venn.js, ts-dedent | MIT |
| Pele (the "layered" layout, see below) | MIT |

elkjs (the Eclipse Layout Kernel) is offered under EPL-2.0 or
GPL-3.0-or-later; it is carried unchanged, and its source is available
from the elkjs package and from the Eclipse ELK project.

## Licence texts

### mermaid

```
The MIT License (MIT)

Copyright (c) 2014 - 2022 Knut Sveidqvist

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

mermaid's own third-party notice (its `THIRD_PARTY_NOTICES`, kept beside
the file as `internal/prdrafts/thirdparty/mermaid/THIRD_PARTY_NOTICES`)
says that its "layered" layout engine is ported from Pele, under this
licence:

```
MIT License

Copyright (c) 2026 kepano

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### KaTeX

```
The MIT License (MIT)

Copyright (c) 2013-2020 Khan Academy and other contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

The KaTeX fonts are part of the KaTeX package and under the same licence.

### gemoji

The emoji list is GitHub's gemoji (https://github.com/github/gemoji, MIT),
as packaged by the `gemoji` npm package:

```
(The MIT License)

Copyright (c) 2014 Titus Wormer

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
'Software'), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Written for this project, after GitHub's public look

Everything else of the GitHub rendering is this project's own:
the markdown renderer and its GitHub additions (`internal/prdrafts`),
the syntax highlighter (`internal/prdrafts/highlight.go`, which uses the
class names of GitHub's highlighting so its colours can be matched), the
style sheet (`web/sections/prrender.css`, colours and spacing after
GitHub's public design) and the icons (drawn for this project). No GitHub
code, style sheet or icon is included.

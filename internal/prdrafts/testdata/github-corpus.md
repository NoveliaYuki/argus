# Corpus of every GitHub feature

An invented pull-request description that uses every feature the
"Render like GitHub" mode supports. The tests check each one; the browser
check shows it in both colour schemes.

## Headings with anchors

### A repeated heading

### A repeated heading

Link to a heading: [jump to the tables](#tables-with-alignment).

## Emphasis and friends

**bold**, *italic*, ***both***, ~~strikethrough~~, `code span`,
a soft line break here
and <kbd>Ctrl</kbd>+<kbd>C</kbd>, H<sub>2</sub>O, x<sup>2</sup>, <ins>inserted</ins>,
<mark>marked</mark>, <abbr title="HyperText Markup Language">HTML</abbr>,
<s>struck</s>, <samp>sample</samp>, <var>n</var>, <q>quoted</q>, and a break<br>after this.

## Autolinks

Visit https://example.com/docs or www.example.org, mail someone@example.com,
and <https://example.net/path>.

## Tables with alignment

| Left | Center | Right |
| :--- | :----: | ----: |
| a    |   b    |     c |
| `1`  | **2**  |    3 |

## Task lists

- [x] done item
- [ ] open item
  - [ ] nested open item

## Lists

1. first
2. second
   1. nested ordered
3. third

- bullet
  - nested bullet
    - deeper bullet

## Block quote

> A quoted paragraph
> over two lines.

## Alerts

> [!NOTE]
> Useful information that users should know.

> [!TIP]
> Helpful advice for doing things better.

> [!IMPORTANT]
> Key information users need to know.

> [!WARNING]
> Urgent info that needs immediate attention.

> [!CAUTION]
> Advises about risks or negative outcomes.

## Footnotes

Here is a simple footnote[^1]. A second one with a word label[^note], and
the first again[^1].

[^1]: The first footnote.
[^note]: A footnote with **markdown**
    and a second line.

## Emoji

Shipped :rocket: with :tada: and :+1:, but :not_an_emoji: stays text.

## Math

Inline math $\sqrt{3x-1}+(1+x)^2$ and with backticks $`a^2+b^2=c^2`$.
It costs $5 and $10 (no math here).

$$\left( \sum_{k=1}^n a_k b_k \right)^2 \leq \left( \sum_{k=1}^n a_k^2 \right) \left( \sum_{k=1}^n b_k^2 \right)$$

```math
\frac{1}{2\pi i}\oint_\gamma \frac{f(z)}{z-a}\,dz = f(a)
```

## Collapsible section

<details>
<summary>Click to expand</summary>

Hidden **markdown** inside.

```sh
echo "inside details"
```

</details>

<details open>
<summary>Open by default</summary>

Visible at once.

</details>

## Code

```go
package main

import "fmt"

// main says hello.
func main() {
	n := 42
	fmt.Println("hello", n, true)
}
```

```js
const greet = (name) => `hi ${name}`; // a comment
export function add(a, b) { return a + b; }
```

```python
def area(r: float) -> float:
    """Area of a circle."""
    return 3.14159 * r ** 2  # approx
```

```json
{ "name": "example", "count": 3, "ok": true, "none": null }
```

```yaml
name: example
on:
  push:
    branches: [main]
enabled: true # a comment
```

```bash
#!/bin/sh
export NAME="world"
echo "hello $NAME" | grep hello
```

```html
<!-- a comment -->
<div class="box" id="main">Hello &amp; welcome</div>
```

```css
.box { color: #fff; margin: 0 auto; }
@media (max-width: 600px) { .box { display: none; } }
```

```sql
SELECT id, name FROM users WHERE active = true ORDER BY name;
```

```unknownlang
plain fallback for an unknown language
```

    indented code block

```diff
 unchanged line
-removed line
+added line
@@ -1,3 +1,3 @@
```

```suggestion
the suggested replacement line
```

## Diagram

```mermaid
graph TD
  A[Start] --> B{Is it working?}
  B -- Yes --> C[Ship it]
  B -- No --> D[Fix it]
```

## Images are never fetched

![A remote image](https://example.com/picture.png)

<img src="https://example.com/other.png" alt="An HTML image" width="100">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://example.com/dark.png">
  <img alt="A picture with sources" src="https://example.com/light.png">
</picture>

## Definition list and other allowed HTML

<dl>
  <dt>Term</dt>
  <dd>Definition</dd>
</dl>

<p align="center">Centred paragraph</p>

<div align="right">Right aligned block</div>

<ruby>漢<rp>(</rp><rt>kan</rt><rp>)</rp></ruby>

---

The end.

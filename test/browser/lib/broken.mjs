// Which short words of a table are drawn on two lines, asked of the page.

// The words and ids of up to 14 characters in the cells of `t` that are drawn on
// two lines, the punctuation around them apart. Each is judged whole, also where
// a link or a bold word cuts it into several nodes. A path is one long run and
// may break.
export const BROKEN = `((t) => {
  const words = [];
  for (const cell of t.querySelectorAll('th, td')) {
    const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT), chars = [];
    let held = null;
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      if (node.parentElement.closest('[aria-hidden="true"]')) continue;
      let box = node.parentElement;
      while (box !== cell && getComputedStyle(box).display === 'inline') box = box.parentElement;
      // What stands in boxes of its own is no one word.
      if (box !== held) chars.push([null, 0, ' ']);
      held = box;
      for (let i = 0; i < node.data.length; i++) chars.push([node, i, node.data[i]]);
    }
    for (const m of chars.map((c) => c[2]).join('').matchAll(/\\S+/g)) {
      if (m[0].replace(/^[^\\p{L}\\p{N}]+|[^\\p{L}\\p{N}]+$/gu, '').length > 14 || m[0].includes('/')) continue;
      const boxes = chars.slice(m.index, m.index + m[0].length).map(([node, i]) => {
        const r = document.createRange();
        r.setStart(node, i);
        r.setEnd(node, i + 1);
        return r.getBoundingClientRect();
      });
      const tops = boxes.map((b) => b.top);
      if (Math.max(...tops) - Math.min(...tops) > boxes[0].height / 2) words.push(m[0]);
    }
  }
  return words;
})`;

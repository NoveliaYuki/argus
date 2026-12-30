// What a server that is there did not give is asked for once more soon, and
// only a second miss is said. With the server away the bar says it and nothing
// is counted. A first miss is forgotten when what was asked for is left.

// The bar takes some seconds to say that the server is away: this is longer.
const AGAIN_MS = 5000;

/** Counts what a server that is there did not answer; connected() says whether it is. */
export function createMisses(connected) {
  const missed = new Map(); // what -> when it first got no answer from a server that is there
  return {
    // Whether `what`, which just got no answer, is still only waited for.
    // askAgain() is called when its second ask is due.
    waits(what, askAgain) {
      if (!connected()) {
        missed.delete(what);
        return true;
      }
      if (!missed.has(what)) {
        missed.set(what, performance.now());
        setTimeout(askAgain, AGAIN_MS);
      }
      return performance.now() - missed.get(what) < AGAIN_MS - 100;
    },
    // Answered, tried again by hand or left.
    forget: (what) => {
      missed.delete(what);
    },
    clear: () => missed.clear(),
  };
}

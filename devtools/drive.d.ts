// For the type check of app/drive/scenarios only.

interface Window {
  /**
   * What one scenario script leaves on window for a later one. Each is
   * evaluated alone, so its type cannot be followed from there to here.
   */
  [left: `__${string}`]: any;
}

// --- The parts of the slime engine only the scenarios reach ------------------

interface Mascots {
  themeData(): { items: Record<string, unknown> };
  hitTest(el: Element, x: number, y: number, slack: number): boolean;
  follow(): void;
}

interface MascotGL {
  /** `res`: how fine its picture on the canvas is. */
  of(el: Element): { state: string, res: number } | null | undefined;
  /** What the canvas counts of itself. */
  state(): {
    slimes: number, painted: number, turns: number, failed: unknown, textureMB: number, parts: number,
    instances: number, bakes: number, repaints: number, holdMs: number, holdMax: number
  };
  tune(settings: { on?: boolean, time?: number, turns?: boolean }): void;
}

interface MascotOutfits {
  info(el: Element): { outfit?: string, prop?: string, drink?: { sipping: unknown } | null } | null | undefined;
}

// A scenario runs in a page that has drawn its slimes, under their bare names.
declare var Mascots: Mascots;
declare var MascotGL: MascotGL;
declare var MascotOutfits: MascotOutfits;

// --- What the scenarios read of the DOM beyond the standard names ------------

interface Animation {
  /** Only a CSS animation has a name, only a transition a property. */
  animationName?: string;
  transitionProperty?: string;
}

interface AnimationEffect {
  target?: Element | null;
  pseudoElement?: string | null;
}

interface HTMLElement {
  /** What the memory map's canvas holder offers to a check. */
  _mem3: {
    probe(): { notes: number, idle: boolean, shown: string[], selected: unknown };
    nodeScreenRect(id: string): { x: number, y: number };
  };
  open?: boolean;
}

// A scenario that looks up what is not there is meant to stop with an error, so
// a lookup gives the element and not `| null`.
interface ParentNode {
  querySelector<K extends keyof HTMLElementTagNameMap>(selectors: K): HTMLElementTagNameMap[K];
  querySelector<E extends Element = HTMLElement>(selectors: string): E;
}
interface Element {
  closest<K extends keyof HTMLElementTagNameMap>(selectors: K): HTMLElementTagNameMap[K];
  closest<E extends Element = HTMLElement>(selectors: string): E;
}

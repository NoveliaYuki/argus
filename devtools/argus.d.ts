// Types shared by the JSDoc comments of the pages and the checks. Development
// only: nothing here is served or embedded. No import or export here, so that
// every name is known everywhere without one.

// The DOM as the pages use it: what they look up is an HTML element, so that
// is what a lookup gives where the selector does not name the tag. A lookup of
// an SVG element says so with a cast.
interface ParentNode {
  querySelector<K extends keyof HTMLElementTagNameMap>(selectors: K): HTMLElementTagNameMap[K] | null;
  querySelector<E extends Element = HTMLElement>(selectors: string): E | null;
  querySelectorAll<K extends keyof HTMLElementTagNameMap>(selectors: K): NodeListOf<HTMLElementTagNameMap[K]>;
  querySelectorAll<E extends Element = HTMLElement>(selectors: string): NodeListOf<E>;
}
interface Element {
  closest<K extends keyof HTMLElementTagNameMap>(selectors: K): HTMLElementTagNameMap[K] | null;
  closest<E extends Element = HTMLElement>(selectors: string): E | null;
}

// --- The slime engine (web/slimes, classic scripts that set globals) --------
// Only the parts the pages outside web/slimes call.

type MascotMood = string;

interface MascotOptions {
  item?: string;
  mood?: MascotMood;
  size?: number;
  seed?: string;
  label?: string;
  interactive?: boolean;
  keepsFace?: boolean;
  lean?: boolean;
  shape?: string;
  jump?: string;
}

/** A project's dot in the orbit. */
interface MascotDot {
  key: string;
  color: string;
}

/** The page's say in one drink (mascot-drink.js). */
interface MascotDrink {
  at: number;
  reach: number;
  hold: number;
  back: number;
  lean?: number;
  swallows?: number[];
  easing?: string;
  rate?: number;
  still?: boolean;
}

/** The timeline of a drink (Mascots.drink), in ms, and the mouth it goes to. */
interface MascotDrinking {
  at: number;
  touch: number;
  leave: number;
  end: number;
  mouth: number[];
  anims: Animation[];
  seek(ms: number, pause?: boolean): void;
  setRate(rate: number): void;
}

/** The pack's logo: its item here, the rest in the outfit scripts. */
interface MascotLogo {
  item?: string;
  [part: string]: unknown;
}

/** A theme pack as the program serves it (docs/THEMES.md). The engine and the
 *  outfits read it; nothing here has checked it but the program. */
interface MascotTheme {
  id?: string;
  name?: string;
  about?: string;
  builtin?: string;
  hasSlimes?: boolean;
  looks?: {
    top?: string;
    designs?: Record<string, string>;
    roles?: { words?: string[]; item?: string }[];
    markers?: { words?: string[]; item?: string }[];
  };
  /** The logo's item, and what the outfit scripts read of it. */
  logo?: MascotLogo;
}

interface Mascots {
  create(options: MascotOptions): HTMLElement;
  setMood(el: Element, mood: MascotMood): void;
  getMood(el: Element): MascotMood | null;
  setItem(el: Element, item: string): void;
  setSize(el: Element, size: number | string | null): void;
  celebrate(el: Element): void;
  hitTest(el: Element, x: number, y: number, tolerance?: number): boolean;
  press(el: Element, e: MouseEvent, near?: boolean, sure?: boolean): boolean;
  claims(el: Element, x: number, y: number, near?: boolean | 'finger'): boolean;
  isOver(el: Element): boolean;
  destroy(el: Element): void;
  paint(el: Element, hooks: { wake(): void } | null): MascotPainted | null;
  svg(item: string, mood?: MascotMood, shape?: string): string;
  dataURL(item: string, mood?: MascotMood): string;
  items(): { name: string; label?: string; kind: string }[];
  moods: MascotMood[];
  readonly aliases: Record<string, string>;
  resolveItem(name: unknown): string;
  ready: Promise<boolean>;
  useTheme(bundle: unknown): boolean;
  loadTheme(url: string): Promise<boolean>;
  theme(): { id: string; name: string; about: string; builtin: string; logo: string; items: number } | null;
  logoItem(): string;
  themeData(): MascotTheme | null;
  drawing(file: string, px: string, ctx?: object): string;
  themeBase(): string | null;
  setOrbit(el: Element, list: MascotDot[]): void;
  drink(el: Element, options: MascotDrink): MascotDrinking | null;
  stopDrink(el: Element, smooth?: boolean): void;
  sipping(el: Element): boolean;
  mouth(el: Element, lean?: number): number[];
  wears(el: Element | string, name: string): boolean;
}

/** The painter that takes slimes onto a canvas (gl.js). */
interface MascotGL {
  spin(host: HTMLElement, spinners: GlSpinners): void;
  tend(el: HTMLElement, how?: { returns?: boolean }): void;
  /** Calls fn in every frame the canvas draws; returns the call that stops it. */
  frames(fn: (now: number) => void): () => void;
  crowd(many: boolean): void;
  comes(el: Element): void;
  forget(el: Element): void;
  release(): void;
  tune(to?: Partial<GlSettings>): GlSettings;
  moved(room?: number): void;
  turn?(theme: string | null): void;
  state(): Record<string, unknown>;
  spun(host: HTMLElement): { spots: number[]; angle: number; tint: number[] | null } | null;
  of(el: HTMLElement): {
    state: GlActor['state'];
    failed: string;
    stale: boolean;
    ahead: boolean;
    nodes: number;
    parts: number;
    frames: number;
    res: number;
    holds: number;
    strips: unknown[][];
    pose: Record<string, string> | null;
    clocks: unknown[][] | null;
  } | null;
}

/** How one change of outfit is played. */
interface MascotWearing {
  mood?: MascotMood | null;
  animate?: boolean;
  rate?: number;
  still?: boolean;
}

interface MascotOutfits {
  outfits: string[];
  readonly labels: Record<string, string>;
  moods: Record<string, MascotMood>;
  readonly props: { name: string; outfit: string; tip: string; switch: boolean; initial: 'on' | 'off'; drink: boolean }[];
  available(): string[];
  attach(el: Element, options?: { tips?: string }): boolean;
  detach(el: Element): void;
  attached(el: Element): boolean;
  wear(el: Element, outfit: string, options?: MascotWearing): unknown;
  play(el: Element, from: string, to: string, options?: MascotWearing & { fromMood?: MascotMood }): unknown;
  finish(el: Element): void;
  seek(el: Element, ms: number, pause?: boolean): boolean;
  seekProp(el: Element, ms: number, pause?: boolean): boolean;
  setRate(el: Element, rate: number): void;
  poke(el: Element, name: string): boolean;
  info(el: Element): Record<string, unknown> | null;
  outfitFor(night: boolean, weather?: string | null): string;
  transitions(): { from: string; to: string; name: string; ms: number; face: number; own: boolean; parts: string[] }[];
}

// --- The canvas of standing slimes (web/slimes/engine/gl*.js) ---------------

/** A matrix [a, b, c, d, e, f]. */
type GlMatrix = number[];

/** A CSS animation of a slime, as a painter keeps its time. */
interface GlClock {
  name: string;
  paused: boolean;
  time: number;
  start: number;
  rate: number;
  delay: number;
  duration: number;
  period: number;
  iterations: number;
  fill: string | undefined;
}
type GlClocks = Map<Element, Record<string, GlClock>>;

/** A CSS animation on an element, as the painter meets it. */
interface GlAnimation extends CSSAnimation {
  effect: KeyframeEffect & { target: Element };
}

/** A movement of one element: its clock's place in the reading, its table. */
interface GlTrack<V> {
  c: number;
  v: V[];
}

/** An element that moves (the first of a reading is the slime's box and has
 *  only its parent). */
interface GlNode {
  parent: number;
  pre: GlMatrix;
  base: GlMatrix;
  track: GlTrack<GlMatrix>[] | null;
  fade: GlTrack<number>[] | null;
  inv: GlMatrix;
  o0: number;
  opacity: number;
  still: number;
  script: string;
  /** Its place in the drawing: which root, which element. */
  at?: number[];
}

/** What is painted once, or once for each phase (frames). */
interface GlPart {
  node: number;
  open: string;
  body: string;
  close: string;
  box: number[];
  frames: string[] | null;
  track?: GlTrack<string>;
  clip: number;
  mask?: boolean;
}

/** A drawing taken apart. */
interface GlReading {
  nodes: GlNode[];
  parts: GlPart[];
  defs: string;
  clocks: { at: number[]; name: string }[];
  textures: GlTexture[];
  theme: string | null;
  used: number;
  /** The reading of the same drawing in the other theme. */
  twin?: GlReading | null;
  failed?: boolean;
  /** A picture ahead of a zoom is on its way. */
  coming?: boolean;
  /** Made at its first frame: for each node the one whose place it has, and
   *  its matrix where that never changes. */
  as?: number[];
  fixed?: (GlMatrix | null)[];
}

/** Where a part lies in the slime's box and in the texture. */
interface GlPlace {
  rect: number[];
  uv: number[][];
}

/** One phase of a part, `i` of part `n`, and where it lies in the texture. */
interface GlTile {
  n: number;
  i: number;
  x: number;
  y: number;
  w: number;
  h: number;
  view: string;
  body: string;
}

interface GlAtlas {
  picture: HTMLImageElement;
  width: number;
  height: number;
  places: (GlPlace | null)[];
  fine: number;
}

interface GlTexture {
  tex: WebGLTexture;
  places: (GlPlace | null)[];
  bytes: number;
  res: number;
  fine: number;
  surface: GlSurface;
  used: number;
}

/** One canvas: over a diagram, or about one slime (the logo). What follows
 *  `moved` is there once setup() and measure() have run. */
interface GlSurface {
  /** Null once the canvas is let go. */
  host: HTMLElement | null;
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  diagram: boolean;
  around: HTMLElement | null;
  lost: boolean;
  badges: Element[];
  badgesAt: number;
  was: string;
  drew: boolean;
  moved: boolean;
  prog: WebGLProgram | null;
  punch: WebGLProgram | null;
  spin: WebGLProgram | null;
  uSpin: Record<string, WebGLUniformLocation | null>;
  spots: Float32Array | null;
  uView: WebGLUniformLocation | null;
  units: (WebGLTexture | null)[];
  next: number;
  uView2: WebGLUniformLocation | null;
  uRect: WebGLUniformLocation | null;
  uRadius: WebGLUniformLocation | null;
  vao: WebGLVertexArrayObject;
  inst: WebGLBuffer;
  spinVao: WebGLVertexArrayObject;
  spotBuffer: WebGLBuffer;
  data: Float32Array;
  watch?: MutationObserver;
  sized?: ResizeObserver;
  /** How long (ms) the picture last drawn of it does at rest; 0 when not asked. */
  lasts: number;
  /** Its picture is out of date: draw as soon as it is in sight. */
  old?: boolean;
  released?: boolean;
  frame: DOMRect;
  w: number;
  h: number;
  round: number;
  dpr: number;
  shown: number;
  angle: number;
  tint: number[] | null;
  repaint: number;
  holes: (number[] | null)[] | null;
  holesOf: number;
}

/** A script's follower: its elements and where it stands (mascot-motion.js). */
interface MascotFollower {
  nodes: Element[];
  x: number;
  y: number;
}

/** What the engine gives a painter of one slime (Mascots.paint). */
interface MascotPainted {
  take(): void;
  follow(bob: GlMatrix | null, dt: number): MascotFollower[];
  give(): void;
}

/** A slime the canvas looks after. What follows `out` is there once it is
 *  watched and has been taken onto the canvas. */
interface GlActor {
  el: HTMLElement;
  gone: number;
  state: 'svg' | 'baking' | 'gl';
  token: number;
  quiet: number;
  surface: GlSurface | null;
  R: GlReading | null;
  T: GlTexture | null;
  key: string | null;
  held: boolean;
  failed: string;
  res: number;
  res_now: number;
  still: number;
  out: boolean;
  beside: boolean;
  /** Its movements composed a moment ahead, into places of their own. */
  peek?: Pick<GlActor, 'local' | 'world' | 'alpha' | 'shown'>;
  /** Outside the window at the last look, if near it. */
  beyond: boolean;
  /** Shown again by a page that keeps it off the document: taken up anew then. */
  returns: boolean;
  hooks: MascotPainted;
  observer: MutationObserver;
  props: Element;
  painting: boolean;
  /** The size on screen at which no picture for a zoom fitted a texture. */
  tooLarge: number;
  /** No try ahead of a zoom before this moment: one failed for another reason. */
  after: number;
  /** A picture ahead of a zoom failed: until it rests only the size on screen is asked for. */
  aheadFailed: boolean;
  saved: GlClocks;
  clocks: GlClock[];
  els: (Element | null)[];
  /** The frame shown of each part that has several. */
  shown: number[];
  world: GlMatrix[];
  alpha: number[];
  local: GlMatrix[];
  lean: { from: number[]; to: number[]; v: number[]; began: number } | null;
  round: number;
  far: boolean;
  stands: boolean;
  left: number;
  top: number;
  width: number;
  x: number;
  y: number;
  unit: number;
}

/** The spinners a page has in one diagram. */
interface GlSpinners {
  spots: Float32Array;
  node: Element;
  view(): { x: number; y: number; k: number };
  still(): boolean;
}

interface GlSettings {
  on: boolean;
  time: number | null;
  limit: number;
  turns: boolean;
  rest: boolean;
}

interface GlStats {
  frames: number;
  passes: number;
  bakes: number;
  holdMs: number;
  holdMax: number;
  repaints: number;
  repaintMs: number;
  instances: number;
  uploads: number;
  draws: number;
  binds: number;
  punched: number;
  turns: number;
  lost: number;
  failed: number;
  combined: number;
  combinedOff: number;
  /** Tries ahead of a zoom that failed, by why. */
  missed: Record<string, number>;
}

// While a drawing is read (gl-sample.js, gl-parts.js, gl-read.js).

/** An animation as described for sampling. */
interface GlDescribed extends GlClock {
  anim: GlAnimation;
  target: Element;
  /** What it sets, and the shares of it at which its keyframes stand. */
  keys: string[];
  stops: number[];
  /** Made of custom properties: it may move whatever is in its element. */
  custom: boolean;
}

/** One movement's tables: which of the elements it reaches it changes, and how. */
interface GlSampled {
  which: number[];
  tables: { m: GlMatrix[] | null; o: number[] | null; p: string[] | null }[];
}

/** A movement before it is named by its clock. */
interface GlSampling<V> {
  d: GlDescribed;
  v: V[];
}

/** What moves one element: matrices, opacities and paints; and what undoes its
 *  matrix, and its opacity, at the start of them all. */
interface GlMoves {
  m: GlSampling<GlMatrix>[];
  o: GlSampling<number>[];
  p: GlSampling<string> | null;
  inv: GlMatrix;
  o0: number;
}
type GlTracks = Map<Element, GlMoves>;

type GlTakenNode = Omit<GlNode, 'track' | 'fade'> & {
  track: (GlSampling<GlMatrix> | GlTrack<GlMatrix>)[] | null;
  fade: (GlSampling<number> | GlTrack<number>)[] | null;
  el?: Element;
};
type GlTakenPart = Omit<GlPart, 'track'> & { track?: GlSampling<string> | GlTrack<string> };

/** A reading being made. */
interface GlTaken {
  nodes: GlTakenNode[];
  parts: GlTakenPart[];
  defs: string;
  clocks?: GlReading['clocks'];
  theme?: string | null;
  textures?: GlTexture[];
  used?: number;
}

/** The shapes of a clip or a mask and their box. */
interface GlShapes {
  body: string;
  box: number[];
}

/** An element pictured whole at each phase. */
interface GlPictured {
  text: string[];
  box: number[];
  track: GlSampling<string>;
}

/** A computed style, or some of one. */
type GlLook = CSSStyleDeclaration | Record<string, string>;

/** A still group a part has open, by its number in the walk. */
interface GlGroup {
  id: number;
  tag: string;
  text: string;
}

/** Where an element of the walk hangs: its node, the matrix and the opacity from
 *  there to it, and the still groups between. */
interface GlSpot {
  at: number;
  acc: GlMatrix;
  alpha: number;
  groups: GlGroup[];
}

/** An element the walk meets. */
interface GlMet {
  node: Element;
  cs: CSSStyleDeclaration;
  tr: GlMoves | undefined;
  script: string;
  frames: GlPictured | undefined;
  mask: GlShapes | undefined;
  /** It becomes a node of its own. */
  moves: boolean;
  fades: GlSampling<number>[] | null;
  opacity: number;
  local: GlMatrix;
}

/** A walk through one svg of a slime. */
interface GlWalk {
  out: GlTaken;
  tracks: GlTracks;
  clipped: Map<Element, GlPictured>;
  masks: Map<Element, GlShapes>;
  /** The part being written, and the one that clips what is being walked (-1: none). */
  part: GlTakenPart | null;
  under: number;
  /** How many still groups it has met. */
  groups: number;
}

/** The reading of one slime under way (gl-take.js). */
interface GlJob {
  a: GlActor;
  /** The slime's when it began: another one now means that it is not wanted any more. */
  token: number;
  key: string;
  res: number;
  bench: HTMLElement[];
  gen: Generator<undefined, GlReading, unknown>;
  /** The reading it is to be the twin of. */
  base: GlReading | null;
}

/** The canvas being drawn and how far it is (gl-draw.js). */
interface GlPass {
  /** Null between two drawings. */
  s: GlSurface | null;
  /** Pixels of the canvas to a px of the page. */
  k: number;
  now: number;
  dt: number;
  /** The quads that wait to be drawn, and those drawn before them. */
  count: number;
  drawn: number;
  /** The units whose textures the waiting quads need, a bit for each. */
  held: number;
  any: boolean;
}

/** What the files of MascotGL give each other. */
interface MascotGLParts {
  // gl-sample.js
  /** When the reading of this frame has had its time. */
  until: number;
  SLICE: number;
  over(): boolean;
  ID: GlMatrix;
  mul(m: GlMatrix, n: GlMatrix): GlMatrix;
  about(m: GlMatrix, ox: number, oy: number): GlMatrix;
  isIdentity(m: GlMatrix): boolean;
  localMatrix(node: Element, cs: CSSStyleDeclaration): GlMatrix;
  bboxOf(node: Element): DOMRect | null;
  PAINT: string[];
  cssAnimations(roots: Element[]): GlAnimation[];
  unsettled(roots: Element[]): boolean;
  keyframeRules(): Record<string, CSSKeyframesRule>;
  clockOf(a: GlAnimation, now: number): GlClock;
  describe(a: GlAnimation, now: number, rules: Record<string, CSSKeyframesRule>): GlDescribed;
  seekPhase(d: GlDescribed, p: number): void;
  sampleCache: Map<string, GlSampled>;
  sample(el: HTMLElement, list: GlDescribed[]): Generator<undefined, GlTracks, unknown>;
  // gl-parts.js
  takeApart(
    svg: Element,
    tracks: GlTracks,
    clipped: Map<Element, GlPictured>,
    masks: Map<Element, GlShapes>,
    out: GlTaken,
  ): Generator<undefined, void, unknown>;
  clippedOf(tracks: GlTracks, list: GlDescribed[], masks: Map<Element, GlShapes>): Generator<undefined, Map<Element, GlPictured>, unknown>;
  // gl-read.js
  propsOf(el: Element): HTMLElement | null;
  rootsOf(el: HTMLElement): HTMLElement[];
  keyOf(a: GlActor): string;
  elementsOf(roots: Element[]): Element[][];
  clocksOf(roots: Element[]): GlClocks;
  benchOf(el: HTMLElement, theme: string | null): HTMLElement[];
  read(a: GlActor, bench: HTMLElement[]): Generator<undefined, GlReading, unknown>;
  // gl-paint.js
  paintAtlas(taken: GlReading, res: number): Promise<GlAtlas>;
  // gl-shaders.js
  UNITS: number;
  STRIDE: number;
  setup(s: GlSurface): boolean;
  // gl-compose.js
  compose(a: GlActor, pass: GlPass, x: number, y: number, slot: number): void;
  /** How far ahead a picture is looked at (ms). */
  AHEAD: number;
  lasts(a: GlActor, pass: GlPass, from: number, x: number, y: number): number;
  poseOf(a: GlActor): Record<string, string>;
  // gl-draw.js
  holds(s: GlSurface): boolean;
  draw(s: GlSurface, now: number, dt: number): boolean;
  /** Set while a frame is drawn that may rest: how long it does is asked. */
  peeks: boolean;
  // gl.js
  poke(): void;
  boost(ms?: number): void;
  bind(s: GlSurface, tex: WebGLTexture): void;
  letGo(T: GlTexture): void;
  // gl-canvas.js
  /** Whether there can be a canvas at all. */
  supported: boolean;
  surfaces: Map<Element, GlSurface>;
  surfaceFor(el: HTMLElement): GlSurface | null;
  prune(): void;
  removeAll(): void;
  releaseAll(): void;
  away(s: GlSurface): boolean;
  tidy(s: GlSurface): void;
  // gl-take.js
  readings: Map<string, GlReading>;
  themeNow(): string | null;
  keyIn(a: GlActor, theme: string | null): string;
  exact(res: number, painted: number): boolean;
  stale(a: GlActor): boolean;
  textureOf(R: GlReading, surface: GlSurface, res: number): GlTexture | null;
  anyOf(R: GlReading, surface: GlSurface): GlTexture | null;
  forgetTextures(s: GlSurface): void;
  take(a: GlActor, R: GlReading, T: GlTexture): void;
  reading(): boolean;
  stopReading(a?: GlActor): void;
  work(): void;
  serve(a: GlActor, res: number): boolean;
  sharpen(a: GlActor, now: number, next: number, room: number): void;
  ahead(a: GlActor): void;
  sweep(): void;
  // gl.js
  hide(a: GlActor, on: boolean): void;
  /** Lets a drawing that was held still move again. */
  unhold(a: GlActor): void;
  /** Whether the last look left some waiting for their turn. */
  waiting: boolean;
  /** Whether there are so many slimes that drawings are not left to move. */
  crowded(a: GlActor): boolean;
  stir(): void;
  /** Asks for the next look with the next frame. */
  soon(): void;
  /** For checks: takes `ms` as what a picture holds a frame for. */
  costs(ms: number): void;
  give(a: GlActor): void;
  run(): void;
  forget(el: HTMLElement): void;
  /** A slime changed hands: the next frame is drawn, however few are due. */
  changed: boolean;
  set: GlSettings;
  stats: GlStats;
  actors: Map<HTMLElement, GlActor>;
  spins: Map<HTMLElement, GlSpinners>;
  repaint: number;
}

// --- Inside the slime engine (web/slimes/engine/mascot*.js, mascots.js) -----
// What a pack says of an item, as far as the engine reads it; every number and
// word of it is checked where used.

interface MascotPart {
  layer?: string;
  bob?: boolean;
  rise?: unknown;
  roams?: boolean;
  orbit?: MascotOrbit;
  pictures?: unknown;
  drawing?: string;
  still?: Record<string, string>;
  states?: Record<string, string>;
}

interface MascotOrbit {
  r?: unknown;
  sample?: string[];
  max?: unknown;
  trail?: { behind?: unknown; drawing?: string }[];
  dot?: string;
  cx?: unknown;
  cy?: unknown;
  squash?: unknown;
  turn?: unknown;
}

interface MascotPlace {
  anchor?: unknown;
  at?: unknown;
  scale?: unknown;
}

interface MascotSpin {
  origin?: unknown[];
  period?: unknown;
  ramp?: unknown;
  speeds?: Record<string, unknown>;
  hover?: unknown;
}

/** An item's own click jump. */
interface MascotJump {
  climb?: unknown[];
  ms: number;
}

interface MascotItem {
  name: string;
  label: string;
  kind: string;
  parts: MascotPart[];
  body: string;
  disabled?: boolean;
  place?: MascotPlace;
  spin?: MascotSpin;
  float?: { period?: unknown; delay?: unknown; easing?: unknown; path?: { at?: unknown; x?: unknown; y?: unknown }[] };
  spring?: { anchor?: unknown; frequency?: unknown; damping?: unknown; keepAbove?: { lowest?: unknown; gap?: unknown } };
  states?: Record<string, { vars?: Record<string, unknown> }>;
  follow?: { range?: unknown; reach?: unknown };
  /** Its free flight, which no page starts. */
  roam?: object | null;
  assist?: unknown;
  jump?: MascotJump;
}

/** Optional custom mascot body and face drawings supplied by a theme pack. */
interface MascotArt {
  body?: string;
  flatBody?: string;
  faces?: Record<string, string>;
}

/** The bundle the program serves. */
type MascotPack = MascotTheme & {
  items?: Record<string, MascotItem>;
  drawings?: Record<string, string>;
  aliases?: Record<string, string>;
  stylesheet?: unknown;
  projectColor?: string;
  mascot?: MascotArt;
};

/** Whose colours a drawing takes. */
interface MascotTint {
  color?: string | null;
  orbit?: MascotDot[];
}

/** A follower on its spring. */
interface MascotSpringPart {
  nodes: (HTMLElement | SVGElement)[];
  ax: number;
  ay: number;
  w: number;
  z: number;
  above: number | null;
  gap: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  past: number[][];
  of?: MascotSpring;
  last?: string;
}

/** The followers of one slime. */
interface MascotSpring {
  parts: MascotSpringPart[];
  bob: Element | null;
  jump: Element | null;
  seen: boolean;
  rests: boolean;
  since: number;
}

/** A follower, the place it is to go to and how low it may be. */
type MascotMove = [MascotSpringPart, number, number, number];

type MascotDrinkState = MascotDrinking & {
  lean: number;
  still: boolean;
  faceOn: number;
  cues: Animation[];
  sipping: boolean;
};

/** The eyes on their way to the pointer. */
interface MascotLookState {
  c: number[];
  v: number[];
  t: number[];
  seen: number;
  rest: boolean;
  we: number;
  wl: number;
  tilt: boolean;
}

interface MascotHitShape {
  node: SVGGeometryElement;
  inv: DOMMatrix;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A live slime, by its element. What is not made by create() is set as the slime needs it. */
interface MascotSlime {
  /** The look it wears. */
  item: string;
  asked: unknown;
  color: string | null;
  mood: string;
  /** The face of a reaction. */
  react: string | null;
  hovered: boolean;
  /** The pointer's move the slime has judged its hover on. */
  judged: string;
  /** The timer that looks again at a hover held off the resting shape; 0 without one. */
  again: number;
  /** Where the hover hop had the slime when the hover ended off its resting shape. */
  raised: { at: number; pose: string } | null;
  timer: number;
  anims: Animation[];
  hit: MascotHitShape[] | null;
  label: string | null;
  prefix: string;
  follow: boolean;
  lean: boolean;
  /** 'logo' or 'leap'. */
  jump: string;
  shape: string | null;
  onClick: ((e: Event) => void) | null;
  interactive: boolean;
  keepsFace: boolean;
  orbit: MascotDot[];
  painter?: { wake(): void } | null;
  painted?: boolean;
  spring?: MascotSpring | null;
  drink?: MascotDrinkState | null;
  eyeBall?: Element | null;
  look?: { range: number; reach: number };
  lookStale?: boolean;
  lookX?: string | null;
  lookY?: string | null;
  lkFacesEl?: Element | null;
  lkFaceStr?: string | null;
  lk?: MascotLookState;
  lkEx?: string | null;
  lkEy?: string | null;
  spinKey?: string | null;
  spinNow?: boolean;
  spinDiv?: Record<string, number>;
  spinRun?: number;
  heartRaf?: number;
  assistRaf?: number;
  assistEl?: Element;
}

/** What the files of Mascots give each other, by the file that gives it. */
interface MascotParts {
  // mascot-art.js
  MOOD_FACE: Record<string, string>;
  MOODS: string[];
  FACES: string[];
  STATE_FACES: Record<string, string[]>;
  FACE_STATE: Record<string, string>;
  COLOR: RegExp;
  CX: number;
  FLOOR: number;
  FLAT_FLOOR: number;
  BODY_R: number;
  FLAT_R: number;
  TOP_Y: number;
  MOUTH: number[];
  HEART: string;
  FACE_DRAW: Record<string, (p?: string) => string>;
  has(table: object, key: string): boolean;
  normMood(mood: unknown): string;
  num(v: unknown, def: number): number;
  fixed(n: number): number;
  flatY(y: number): number;
  twinkle(cx: number, cy: number, r: number): string;
  defs(p: string): string;
  body(p: string, shape: string): string;
  zzz(): string;
  // mascot-pack.js
  pack: {
    theme: MascotPack | null;
    items: Record<string, MascotItem>;
    order: string[];
    aliases: Record<string, string>;
    draw: Record<string, string>;
    base: string | null;
  };
  NONE: MascotItem;
  easingOf(e: unknown, def: string): string;
  takeItems(items: Record<string, MascotItem>): void;
  takeAliases(aliases: Record<string, string>): void;
  themeRules(): void;
  themeSheet(bundle: MascotPack): void;
  announceTheme(bundle: MascotPack): void;
  resolveItem(name: unknown): string;
  partsOf(look: string): string[];
  itemOf(look: string): MascotItem;
  wears(look: string, name: string): boolean;
  items(): { name: string; label: string; kind: string }[];
  themeInfo(): ReturnType<Mascots['theme']>;
  logoItem(): string;
  // mascot-markup.js
  drawingOf(file: unknown, px: string, ctx?: MascotTint): string;
  markup(item: string, face: string | null, live: boolean, p: string, shape?: string | null, ctx?: MascotTint): string;
  crestOf(item: string, doc: Document, shape?: string | null): number;
  reachOf(item: string, doc: Document): number;
  sidesOf(item: string, doc: Document): number[];
  forgetMeasures(): void;
  // mascot-motion.js
  state: WeakMap<Element, MascotSlime>;
  live: Set<HTMLElement>;
  springs: Set<HTMLElement>;
  reduce: { matches: boolean; addEventListener?: MediaQueryList['addEventListener'] };
  nowMs(): number;
  later(fn: () => void): void;
  wake(st: MascotSlime | undefined): void;
  applyFace(el: HTMLElement): void;
  startFadeNow(el: Element): void;
  springOf(el: HTMLElement, st: MascotSlime): void;
  springBefore(part: MascotSpringPart, at: number): number[];
  springPlace(x: number, y: number): string;
  paint: Mascots['paint'];
  // mascot-pointer.js
  hitTest: Mascots['hitTest'];
  hovers(el: Element, x: number, y: number, tolerance?: number): boolean;
  /** What tells one move of the pointer from the next. */
  moveOf(e: MouseEvent): string;
  claims: Mascots['claims'];
  lookDirty(): void;
  ensureListener(doc: Document): void;
  setLook(el: Element, st: MascotSlime, x: string | null | undefined, y: string | null | undefined): void;
  leanFace(el: Element, st: MascotSlime): void;
  // mascot-jump.js
  JUMP_MS: number;
  LOGO_MS: number;
  BODY_W: number;
  BODY_H: number;
  SQUASH_FRAMES: Keyframe[];
  OUTLINE_PTS: Record<string, number[][]>;
  outlinePoints(shape: string): number[][];
  posesOfJump(): number[][];
  topPath(poses: number[][]): number[][];
  topAt(path: number[][], t: number): number[];
  jumpFrames(poses?: number[][], ms?: number): Keyframe[];
  shadowFrames(poses?: number[][], ms?: number): Keyframe[];
  logoFit(el: Element): number;
  logoJumpFrames(fit: number): Keyframe[];
  logoShadowFrames(fit: number): Keyframe[];
  assistOf(look: string): MascotJump | null;
  assistFit(jump: MascotJump, el: Element): { peak: number; plan: MascotPlan };
  assistStill(peak: number): Keyframe[];
  assistCeiling(el: Element): number | null;
  liftPeak(jump: MascotJump): number;
  jumpEdge(el: Element, pad?: number): number | null;
  itemRiseOf(st: MascotSlime): number;
  // mascot-click.js
  settle(el: HTMLElement): void;
  press: Mascots['press'];
  celebrate(el: Element): void;
  stopJump(st: MascotSlime | undefined): void;
  // mascot-drink.js
  drink: Mascots['drink'];
  stopDrink: Mascots['stopDrink'];
  mouthAt(st: MascotSlime, deg: number): number[];
  // mascots.js
  setOver(el: Element, on: boolean): void;
  setReact(el: Element, face: string | null): void;
}

/** The plan of one assisted jump: its poses, the four numbers' keyframes and its length. */
interface MascotPlan {
  ms: number;
  poses: number[][];
  vars: Record<string, { offset: number; value: number }[]>;
}

/** pictures.js: the parts of a pack that are drawn from sprite sheets. */
interface MascotPictures {
  markup(part: { pictures?: unknown }): string;
  attach(el: Element): void;
  detach(el: Element): void;
  state(el: Element): { clip: string; frame: number; pose: string | undefined; visible: boolean; shown: string }[];
  running(): boolean;
}

/**
 * What the pack's logo holds, as far as the outfit scripts read it; every
 * number and word of it is checked where used.
 */
type OutfitPartDef = {
  name: string;
  drawing: string;
  origin?: unknown;
  plainDrop?: unknown;
  layer?: string;
  switch?: string;
  when?: string;
};
type OutfitPropStep = { target?: string; keyframes?: unknown; at?: unknown; ms?: unknown; easing?: unknown };
type OutfitPropDef = {
  outfit: string;
  part?: string;
  hit?: unknown;
  hitOff?: unknown;
  hitShape?: unknown;
  hover?: { transform?: string; origin?: unknown };
  tip?: unknown;
  tipOff?: unknown;
  switch?: unknown;
  initial?: string;
  origins?: Record<string, Record<string, unknown>>;
  drink?: Record<string, unknown>;
  steps?: OutfitPropStep[];
  still?: string;
  ms?: unknown;
};
type OutfitSceneDef = {
  name?: string;
  ms?: unknown;
  face?: unknown;
  drink?: { prop?: string; at?: unknown };
  steps?: { part?: string; keyframes?: unknown; at?: unknown; ms?: unknown; easing?: unknown }[];
};
type OutfitLogoPack = {
  outfits?: Record<string, { label?: unknown; worn?: OutfitPartDef[]; props?: OutfitPartDef[] }>;
  effects?: OutfitPartDef[];
  props?: Record<string, OutfitPropDef>;
  act?: unknown;
  transitions?: Record<string, OutfitSceneDef>;
};
type OutfitStep = { t: string; f: Keyframe[]; at: number; dur: number; ease: string };
type OutfitDrink = {
  md: MascotDrinking;
  anims: Animation[];
  node: SVGElement | HTMLElement;
  touch: number;
  leave: number;
  end: number;
  mouth: number[];
  pose: string;
  stop(smooth: boolean): void;
  seek(ms: number, pause?: boolean): void;
  setRate(rate: number): void;
};
type OutfitPlaying = {
  from: string;
  to: string;
  name: string;
  ms: number;
  rate: number;
  anims: Animation[];
  moodDone: boolean;
  mood: MascotMood | null;
  still: boolean;
  drink?: OutfitDrink | null;
  cue?: Animation;
  end: Animation;
};
type OutfitPoked = { name: string; anims: Animation[]; end: Animation | null; cls: string; drink: OutfitDrink | null };

/** A dressed mascot. */
interface OutfitDressed {
  el: HTMLElement;
  opts: { tips?: string };
  /** the prefix of its drawings' ids */
  p: string;
  current: string;
  playing: OutfitPlaying | null;
  off: Record<string, boolean>;
  prop: OutfitPoked | null;
  rate: number;
  layer: HTMLElement;
  worn?: SVGGElement;
  act?: SVGGElement;
  onJump: () => void;
  onResize: () => void;
  sizes?: ResizeObserver;
  observer?: MutationObserver;
  moodAsked?: MascotMood;
  moodSet?: MascotMood | null;
}

/** A prop's drink, its numbers checked. */
interface OutfitDrinkDef {
  carry: string;
  touch: number[];
  turn: number;
  at: number;
  reach: number;
  hold: number;
  back: number;
  lift: number;
  easing: string;
  lean: number;
  swallows: number[];
}

/** What the files of MascotOutfits give each other, by the file that gives it. */
interface OutfitParts {
  // outfit-pack.js
  M: Mascots;
  reduce: { matches: boolean };
  OUTFITS: string[];
  MOODS: Record<string, MascotMood>;
  CX: number;
  NAME: RegExp;
  CLASS: RegExp;
  TRANSFORM: RegExp;
  fixed(n: number): string;
  isRate(rate: unknown): boolean;
  num(v: unknown, def: number): number;
  pt(q: unknown, def: number[]): number[];
  partsOf(o: string, layer: 'worn' | 'props'): OutfitPartDef[];
  effectsOf(layer: 'worn' | 'props'): OutfitPartDef[];
  labels(): Record<string, string>;
  propDefs(): Record<string, OutfitPropDef>;
  defOf(key: string | null): OutfitPartDef | null;
  originOf(key: string | null): number[];
  switchesOf(): string[];
  startsOff(name: string): boolean;
  keyframes(list: unknown): Keyframe[];
  easing(e: unknown, def: string): string;
  step(t: string, f: Keyframe[], at: number, dur: number, ease?: string): OutfitStep;
  fadeOut(t: string, at: number, dur: number, to?: string): OutfitStep;
  fadeIn(t: string, at: number, dur: number, from?: string): OutfitStep;
  sceneOf(
    from: string,
    to: string,
  ): { name: string; ms: number; face: number; drink?: { prop: string; at: number } | null; steps: OutfitStep[] };
  drinkOf(def: OutfitPropDef): OutfitDrinkDef | null;
  normOutfit(o: string): string;
  outfitFor(night: boolean, condition?: string | null): string;
  transitions(): ReturnType<MascotOutfits['transitions']>;
  available(): string[];
  // outfit-dress.js
  state: WeakMap<Element, OutfitDressed>;
  themeRules(): void;
  inject(st: OutfitDressed): void;
  propLayer(st: OutfitDressed): HTMLDivElement;
  markWorn(st: OutfitDressed): void;
  place(st: OutfitDressed): void;
  setAttr(st: OutfitDressed, name: string, value: string | null): void;
  partNode(st: OutfitDressed, key: string): Element | null | undefined;
  clock(ms: number, rate: number, done: () => void): Animation;
  switchState(st: OutfitDressed, name: string): 'on' | 'off';
  hiddenBySwitch(st: OutfitDressed, key: string): boolean;
  markSwitches(st: OutfitDressed, outfits: string[], leaving: string | null): void;
  switchTips(st: OutfitDressed): void;
  allParts(st: OutfitDressed, outfit: string): string[];
  // outfit-props.js
  stopProp(st: OutfitDressed, smooth?: boolean): void;
  propSteps(st: OutfitDressed, def: OutfitPropDef, offset: number, rate: number): Animation[];
  startDrink(st: OutfitDressed, def: OutfitPropDef, offset: number, rate: number, still: boolean): OutfitDrink | null;
  poke(el: Element, name: string): boolean;
  seekProp(el: Element, ms: number, pause?: boolean): boolean;
  // outfit-play.js
  finish(st: OutfitDressed): void;
  show(st: OutfitDressed, outfit: string, mood?: MascotMood | null): void;
  wear(el: Element, outfit: string, opts?: MascotWearing): OutfitPlaying | null;
  play(el: Element, from: string, to: string, opts?: MascotWearing & { fromMood?: MascotMood }): OutfitPlaying | null;
  seek(el: Element, ms: number, pause?: boolean): boolean;
}

interface Window {
  MascotPictures?: MascotPictures;
  MascotParts?: MascotParts;
  OutfitParts?: OutfitParts;
  MascotGLParts?: MascotGLParts;
  /** Set before gl.js loads: it paints nothing. */
  MascotGLOff?: boolean;
}

// --- The page's own globals (web/app/theme-boot.js, shell.js) ---------------

/** iOS Safari's mark of a page opened from the home screen. */
interface Navigator {
  standalone?: boolean;
}

/** The first response's data block (internal/server/page.go). */
interface BootData {
  snapshot?: Snapshot;
  theme?: MascotTheme | null;
  themeId?: string;
}

interface Window {
  // Absent under the Professional look, until a change to Slimes.
  Mascots?: Mascots;
  MascotGL?: MascotGL;
  MascotOutfits?: MascotOutfits;
  AgentMonitorEngine?: { modules: string[]; styles: string[]; scripts: string[]; ran: Record<string, boolean>; written: boolean };
  AgentMonitorBoot?: BootData | null;
  AgentMonitorUnveil?: () => void;
  AgentMonitorSections?: SectionDef[];
  AgentMonitor?: Record<string, unknown>;
}

// --- The sections -----------------------------------------------------------

/** What a section reaches the page through (shell.js). */
type AppContext = typeof import('../web/app/shell.js').app;

interface HeaderState {
  title?: string;
  count?: number | string | null;
  kind?: string | null;
  keepKind?: boolean;
  back?: { label: string; go: () => void; className?: string } | null;
  controls?: Node | Node[] | null;
}

interface SectionHeader {
  set(state: HeaderState): void;
  back(): (() => void) | null;
  root: HTMLElement;
  title: HTMLElement;
  extra: HTMLElement;
  actions: HTMLElement;
}

interface SectionContext {
  id: string;
  root: HTMLElement;
  header: SectionHeader;
  body: HTMLElement;
  app: AppContext;
}

interface SectionView {
  show?(sub: string, changed?: boolean): void;
  hide?(): void;
  /** The way back of what is open on the page, or nothing to go back from. */
  back?(): (() => void) | null;
}

interface SectionDef {
  id: string;
  title?: string;
  icon?: string;
  order?: number;
  group?: string;
  skin?: string;
  rail?: boolean;
  /** Which of its addresses are one page. */
  page?(sub: string): string;
  create(ctx: SectionContext): SectionView | void;
}

// --- The page's picture (web/app/store.js, from /api/stream) ----------------

/** One source of the freshness table. */
interface FreshSource {
  id: string;
  name: string;
  checkedAt?: string | null;
  changedAt?: string | null;
  everySeconds?: number;
  idle?: boolean;
}

/** The table as last sent, and when it came on this page's clock. */
interface FreshTable {
  at: number;
  serverTime: string;
  sources: FreshSource[];
}

interface Weather {
  condition: string;
  label?: string;
  temp?: number;
}

interface PageState {
  serverTime?: string;
  updatedAt?: string | null;
  delayed?: boolean;
  resuming?: boolean;
  status?: Record<string, { state: string }>;
  counts?: { working: number };
  weather?: Weather | null;
  notices?: { id: string; level: string; text: string }[];
  sources?: { name: string; id?: string; ok?: boolean; reason?: string; failingSince?: string | null }[];
  live?: { refreshSeconds?: number; fresh?: FreshSource[] };
}

/** A team of the configuration, as a snapshot lists it. */
interface Team {
  key: string;
  label?: string;
  color?: string;
  project?: boolean;
  repos?: string[];
  prPreviews?: boolean;
}

/** app of a snapshot: the program and its configuration. */
interface ProgramInfo {
  build?: string;
  timeZone?: string;
  ui?: { theme?: string; logoOutfits?: boolean; powerMode?: string };
  theme?: { id?: string; hasSlimes?: boolean };
  features?: Record<string, boolean>;
}

interface ActivityEvent {
  id: string;
  time: string;
}

interface Snapshot {
  app?: ProgramInfo;
  teams?: Team[];
  bots: unknown[];
  state?: PageState | null;
  events?: ActivityEvent[];
  /** The test queue, where one is set up; its stream message replaces it. */
  suites?: QueueView;
}

/** What the page reads of the test queue (internal/suites, View). */
interface QueueView {
  power?: QueuePower;
}

/** The queue's power mode, as its mode.json says or its tool answers. */
interface QueuePower {
  mode: string;
  effective: string;
  /** Why mode.json could not be used. */
  problem?: string;
  /** mode.json, or the queue folder, was not found. */
  absent?: boolean;
}

// --- The feeds of /api/v3 (docs/v3) ----------------------------------------

/** A good answer of pipeline, task or job: asys's own keys and these. */
interface V3Answer {
  source: 'live' | 'demo';
  fresh_s: number;
}

interface V3Failure {
  error: string;
  source: 'live' | 'demo' | 'off' | 'none';
}

// The documents are asys's own, passed on by internal/v3; the demo of that
// package writes some keys that asys does not.

/** A question put to the owner. */
interface NeedsOwner {
  question?: string;
  options?: string[];
  recommendation?: string | null;
  reason?: string | null;
  /** The owner's words that can be read two ways. */
  quote?: string | null;
  /** What was left open, or what the yes is for. */
  about?: string | null;
  since?: string | null;
}

interface PipeStep {
  job: string;
  kind?: string;
  agent?: string | null;
  model?: string | null;
  status: string;
  started?: string | null;
  ended?: string | null;
  duration_s?: number | null;
  last_note?: string | null;
  cause?: string | null;
  cause_class?: string | null;
  beat_age_s?: number | null;
  /** The demo's only. */
  attempt?: number;
}

interface PipeTask {
  task: string;
  title?: string | null;
  project?: string | null;
  state: string;
  priority?: string | null;
  priority_reason?: string | null;
  effort?: string | null;
  cap_tokens?: number | null;
  spent_tokens?: number;
  code_red?: boolean;
  stalled?: boolean;
  /** The demo's only, like cancel_reason and kind. */
  stalled_reason?: string;
  cancel_reason?: string;
  kind?: string;
  needs_owner?: NeedsOwner | null;
  waiting?: { kind?: string | null; detail?: string | null; wake?: string | null; since?: string | null } | null;
  watches?: { on?: string | null; since?: string | null }[];
  after?: string[];
  parent?: string | null;
  children?: string[];
  since?: string | null;
  done_at?: string | null;
  criteria?: { met: number; total: number };
  review?: { badge: string; review: string | null; note?: string };
  steps?: PipeStep[];
}

/** A question that waits, with the task and the coordinator it is of. */
type WaitingQuestion = NeedsOwner & { task?: string; title?: string | null; coordinator?: string | null };

/** A task with a question to the owner. */
type PipeAsking = PipeTask & { needs_owner: NeedsOwner };

/** The agent of one lane: the Orchestrator or a coordinator. */
interface PipeLane {
  name: string;
  kind: string;
  projects?: string[];
  tasks?: PipeTask[];
  /** The Orchestrator's lane only. */
  vault?: { pending: number; passes: number };
  /** The demo's only. */
  model?: string;
}

/** GET /api/v3/pipeline (docs/v3/PIPELINE-API.md). */
interface Pipeline extends V3Answer {
  schema: 1;
  generated_at?: string;
  counts?: Record<string, number>;
  lanes: PipeLane[];
  edges?: { from: string; to: string; type: 'after' | 'parent' }[];
  /** Tasks this reader may not see. */
  hidden?: { task: string; label: string }[];
}

/** A change in a task file's history. */
interface TaskChange {
  ts: string;
  actor: string;
  change: string;
}

interface DoneMean {
  n: number;
  text: string;
  met: boolean;
  evidence?: string | null;
}

/** The receipt of a task's newest review. */
interface ReviewReceipt {
  badge: string;
  verdict?: string | null;
  reviewer_family?: string | null;
  reviewer_model?: string | null;
  /** Findings by class: must_fix, should_fix and nit; the demo has its own. */
  counts?: Record<string, number | null>;
  created_at?: string | null;
  same_family?: boolean;
  note?: string;
  /** The demo's only. */
  builder_family?: string;
}

/** GET /api/v3/task/{T-n}: the task as the pipeline has it, and its file. Of a
 *  task this reader may not see there is the id and `masked`. */
interface TaskDocument extends V3Answer, Omit<PipeTask, 'state'> {
  schema: 1;
  generated_at?: string;
  masked?: string;
  state?: string;
  coordinator?: string | null;
  owner_words?: string | null;
  done_means?: DoneMean[];
  checks?: string[];
  plan?: string | null;
  review_receipt?: ReviewReceipt | null;
  result_summary?: string | null;
  delivered?: string | null;
  md?: string | null;
  md_path?: string | null;
  history?: TaskChange[];
  /** The reports it names that can be opened. */
  documents?: string[];
}

/** A commit of a job's result: its hash; the demo adds the subject. */
type JobCommit = string | { sha: string; subject: string };

/** A check of a job's result: cmd, exit and output_tail; the demo has status
 *  and seconds. The other names no writer sends; the page takes them too. */
interface JobCheck {
  cmd?: string;
  exit?: number;
  output_tail?: string;
  status?: string;
  seconds?: number;
  ok?: boolean;
  result?: string;
  name?: string;
  command?: string;
  detail?: string;
  output?: string;
}

/** What `worker finish` recorded; the demo has no schema and status. */
interface JobResult {
  schema?: 1;
  status?: string;
  summary?: string;
  branch?: string | null;
  commits?: JobCommit[];
  files_changed?: string[];
  checks?: JobCheck[] | Record<string, string | JobCheck>;
  criteria?: { n: number; met: boolean; evidence: string }[];
  lessons?: string[];
  next?: string | null;
}

/** GET /api/v3/job/{J-n}: the job, what it was asked and what it left. Of a job
 *  whose task this reader may not see there are its id, its task and `masked`. */
interface JobDocument extends V3Answer {
  schema: 1;
  generated_at?: string;
  masked?: string;
  id?: string;
  job?: string;
  task?: string | null;
  kind?: string;
  agent?: string | null;
  model?: string | null;
  status?: string;
  started?: string | null;
  ended?: string | null;
  duration_s?: number | null;
  cause?: string | null;
  cause_class?: string | null;
  last_note?: string | null;
  attempt?: number;
  parent_job?: string | null;
  branch?: string | null;
  spec_md?: string;
  spec_truncated?: boolean;
  journal?: { ts?: string; note?: string }[];
  result?: JobResult | null;
  /** The reports its result names that can be opened. */
  documents?: string[];
  /** The ends of stdout and stderr. */
  log_tail?: Record<string, string>;
  /** The demo's only. */
  title?: string;
  coordinator?: string;
  beat_age_s?: number;
}

/** A Markdown report that a job or task names (GET /api/v3/document/{id}). */
interface ReportDocument extends V3Answer {
  schema: 1;
  id: string;
  name: string;
  title: string;
  date: string | null;
  md: string;
  stamp: string;
}

/** A report in the list of a task (GET /api/v3/documents/{id}). */
interface ListedReport {
  job: string;
  name: string;
  title: string;
  date: string | null;
}

interface V3Documents {
  task: TaskDocument;
  job: JobDocument;
  report: ReportDocument;
}

/** A reading of one document, as web/v3/data.js hands it on. */
type DocAnswer<D> =
  | { ok: true; data: D; error: ''; status: 200; body?: undefined; aborted?: undefined }
  | { ok: false; data: null; error: string; status: number; body?: unknown; aborted?: boolean };

// --- The work feed (GET /api/work, internal/work) ---------------------------

/** A request the reader may not see has `masked` in place of what it asks. */
interface VaultRequest {
  request: string;
  masked?: string;
  role?: string;
  tier?: number;
  requester?: string;
  task?: string;
  since?: string;
}

interface VaultPass {
  pass: string;
  masked?: string;
  role?: string;
  requester?: string;
  expires_in_s?: number;
}

/** The snapshot of the agent system with the feed's own fields. Without a
 *  good reading only the feed's own are there. The pages read no more of the
 *  snapshot than what has a shape here. */
interface WorkFeed {
  source: 'demo' | 'command' | 'file' | 'off';
  interval_s: number;
  fresh_s: number | null;
  generated_age_s: number | null;
  error: string;
  answer_words: boolean;
  schema?: 1;
  generated_at?: string;
  vault?: { pending?: VaultRequest[]; passes?: VaultPass[]; revoke_failed?: unknown[] };
  /** One entry for each question that waits for the owner. */
  needs_owner?: unknown[];
}

// --- The Agents diagram (web/v3/agents-model.js makes it) -------------------

interface AgentProgress {
  met: number | null;
  total: number | null;
  spent: number | null;
  cap: number | null;
}

/** One agent's card. */
interface AgentBox {
  id: string;
  type: 'orchestrator' | 'coordinator' | 'worker';
  name: string;
  role: string;
  model: string;
  state: string;
  task: string;
  taskId: string;
  note: string;
  started: string;
  href: string;
  lane: string;
  progress: AgentProgress | null;
  // The Orchestrator's and a coordinator's.
  projects?: string[];
  openTasks?: number;
  stack?: Record<string, number>;
  avatars?: { job: string; kind: string }[];
  needs?: { task: string; title: string; question: string; reason: string; options: string[]; since: string; q: NeedsOwner }[];
  vault?: PipeLane['vault'] | null;
  workers?: number;
  // The Orchestrator's.
  vaultOpen?: number;
  orderCount?: number;
  vaultRequests?: Omit<VaultRequest, 'masked'>[];
  passes?: VaultPass[];
  // A worker's.
  agent?: string;
  project?: string;
  causeClass?: string;
  ended?: string;
  beat?: number | null;
  parent?: string;
}

/** An age a tooltip counts on. */
interface AgentAge {
  since: number;
  words: string;
}

interface AgentLink {
  id: string;
  from: string;
  to: string;
  type: 'worker' | 'order' | 'vault';
  label: string;
  faded?: boolean;
  short?: string;
  missions?: string[];
  requests?: VaultRequest[];
  title?: string;
  lines?: (string | (string | AgentAge)[])[];
}

interface AgentsDiagram {
  boxes: AgentBox[];
  links: AgentLink[];
}

interface ReportHead {
  schema: 1;
  mode: 'live' | 'demo' | 'off';
  state: 'ok' | 'unavailable' | 'refused' | 'unreadable' | 'unknown';
  error: string;
  generated_at: string;
  /** The server's clock at the answer: only the daily check has it. */
  now?: string;
  reader: string | null;
}

/** Inside a report, null means agent-sys did not say; it is never 0. */
interface UsageRow {
  day: string;
  name: string;
  kind?: 'bot' | 'project' | 'workers' | 'other';
  input: number;
  cache_write: number;
  cache_read: number;
  output: number;
  calls: number;
}

interface TaskUsage {
  task: string;
  done_at: string | null;
  input: number;
  cache_write: number;
  cache_read: number;
  output: number;
  calls: number;
}

interface WeekUsage {
  metric: string;
  week_used: number | null;
  weekly_tokens: number | null;
  budget_state: 'set' | 'none' | 'unknown';
  percent: number | null;
  reached_100_at: string | null;
  alerts_sent: number[] | null;
  alert_marks: number[] | null;
  complete: boolean;
  top_bots: { name: string; kind: string; tokens: number }[] | null;
  other_bots_tokens: number | null;
  top_tasks: { task: string; title: string; tokens: number }[] | null;
  top_jobs: { job: string; task: string; tokens: number }[] | null;
  /** Only in the answer for one week, like tasks. */
  rows?: UsageRow[] | null;
  tasks?: TaskUsage[] | null;
}

interface FailureReport {
  from: string | null;
  to: string | null;
  total: number | null;
  by_class: Record<string, number> | null;
  by_agent: Record<string, number> | null;
  by_day: { day: string; total: number; by_class: Record<string, number> }[] | null;
  causes:
    | {
        class: string;
        cause: string;
        count: number;
        agents: Record<string, number>;
        first: string | null;
        last: string | null;
        jobs: string[];
        example: string;
        repair_task: string | null;
      }[]
    | null;
  causes_not_shown: number | null;
  /** Only in the answer of /api/v3/reports/failures, like its count. */
  deaths?:
    | {
        job: string;
        task: string;
        agent: string;
        status: string;
        cause: string;
        cause_class: string;
        ended_at: string | null;
      }[]
    | null;
  deaths_not_shown?: number | null;
}

interface Week {
  week: string;
  week_start: string | null;
  week_end: string | null;
  saved_at: string | null;
  origin: 'saved' | 'records';
  usage: WeekUsage | null;
  failures: FailureReport | null;
  checks: { days: CheckDay[] } | null;
}

interface CheckDay {
  day: string;
  at: string | null;
  flagged: number;
  by_kind: Record<string, number>;
}

interface Checks {
  reviews_seen_at: string | null;
  total: number | null;
  by_kind: Record<string, number> | null;
  findings:
    | {
        kind: string;
        task: string;
        title: string | null;
        coordinator: string | null;
        project: string | null;
        since: string | null;
        detail: string;
      }[]
    | null;
  findings_not_shown: number | null;
  unknown_total: number | null;
  unknown: { task: string; title: string; coordinator: string; why: string }[] | null;
  days: CheckDay[] | null;
}

/** A report as the pages hold it: an answer, or only why there is none. */
interface ReportAnswer {
  state: ReportHead['state'];
  error: string;
  mode?: ReportHead['mode'];
  generated_at?: string;
  now?: string;
  weeks?: Week[] | null;
  week?: Week | null;
  failures?: FailureReport | null;
  checks?: Checks | null;
}

type WeeksReport = ReportHead & { weeks_not_shown: number; weeks: Week[] | null };
type WeekReport = ReportHead & { week: Week | null };
type FailuresReport = ReportHead & { failures: FailureReport | null };
type ChecksReport = ReportHead & { checks: Checks | null };

// --- The notes of Memory (/api/v3/memory, web/v3/memory) --------------------

/** A note as the map and the lists hold it. */
interface MemNote {
  id: string;
  title: string;
  kind: string;
  namespace: string;
  scope?: string;
  owner: string;
  date: string;
  confidence: string;
  status: string;
  excerpt: string;
  task: string | null;
  topic: string | null;
  stamp: string;
}

/** A note read whole, as the reader shows it. */
interface MemNoteFull extends MemNote {
  body?: string;
  quote?: string;
  source?: string;
  saved_at?: string;
  superseded_by?: string;
  supersedes?: string;
  review_date?: string;
  expires?: string;
}

/** The last reading of the memory for a coordinator's lessons (web/v3/data.js):
 *  the notes of /api/v3/memory/graph, or why there are none. */
type LessonsAnswer = { nodes: MemNote[]; err?: undefined } | { err: { message?: string }; nodes?: undefined };

interface MemEdge {
  from: string;
  to: string;
  type: string;
}

/** A pinned shape and colour tone for a Memory author mark. */
interface MemAuthorMark {
  shape: string;
  tone: string;
}

// --- The read-only Expenses ledger (/api/v3/expenses, web/v3/expenses) ------

interface ExpenseOrg {
  id: string;
  name: string;
  color: string;
  monthlyBudgetUsd?: number;
  notes?: string;
}

interface ExpenseKind {
  id: string;
  label: string;
  color: string;
}

interface ExpenseEntry {
  id: string;
  timestamp: string;
  title: string;
  amountOriginal: number;
  currency: string;
  fxRate: number;
  fxSource: string;
  amountUsd: number;
  amountEur: number;
  organizationId: string;
  kindId: string;
  agent: string;
  provider?: string;
  model?: string;
  reason: string;
  how: string;
  reference?: string;
  billing?: string;
  tags?: string[];
}

interface ExpensesView {
  version: number;
  origin: string;
  configured: boolean;
  exists: boolean;
  fallbackFxRate: number;
  organizations: ExpenseOrg[];
  kinds: ExpenseKind[];
  entries: ExpenseEntry[];
  error?: string;
}

// --- The vendored KaTeX (web/vendor/katex, a classic script) ----------------

interface Window {
  /** Loaded only when a description has math (web/sections/prrender.js). */
  katex?: { render(tex: string, into: HTMLElement, options: Record<string, unknown>): void };
}

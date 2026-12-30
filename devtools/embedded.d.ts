// For the type check of the window's scripts (app/internal/page/shell) and the
// diagram's frame (internal/prdrafts/frame) only.

interface Window {
  /** The app's bridge to the page, there in its window. */
  mygo: {
    call(method: string, ...args: unknown[]): Promise<unknown>;
    on(event: string, heard: (data: any) => void): void;
  };
  /** The vendored mermaid, loaded before the frame's script. */
  mermaid: {
    initialize(settings: Record<string, unknown>): void;
    render(id: string, code: string): Promise<{ svg: string }>;
  };
}

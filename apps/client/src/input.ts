const HANDLED = new Set([
  "KeyW", "KeyA", "KeyS", "KeyD",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "Space", "KeyE", "KeyR", "KeyK", "KeyM", "KeyL", "Escape", "Enter",
]);

export interface ScreenInput {
  /** Screen-space direction: dx right, dy down. Zero vector = no steering. */
  dx: number;
  dy: number;
  boost: boolean;
}

/** Keyboard state → screen-space input. main.ts maps it onto the planet using the camera. */
export class Input {
  private held = new Set<string>();
  private pressed = new Set<string>();

  constructor(target: Window = window) {
    target.addEventListener("keydown", (e) => {
      if (!HANDLED.has(e.code)) return;
      e.preventDefault();
      if (!this.held.has(e.code)) this.pressed.add(e.code);
      this.held.add(e.code);
    });
    target.addEventListener("keyup", (e) => this.held.delete(e.code));
    target.addEventListener("blur", () => this.held.clear());
  }

  /** True once per key press. */
  consumePressed(code: string): boolean {
    const had = this.pressed.has(code);
    this.pressed.delete(code);
    return had;
  }

  read(): ScreenInput {
    const h = this.held;
    let dx = 0;
    let dy = 0;
    if (h.has("KeyA") || h.has("ArrowLeft")) dx -= 1;
    if (h.has("KeyD") || h.has("ArrowRight")) dx += 1;
    if (h.has("KeyW") || h.has("ArrowUp")) dy -= 1;
    if (h.has("KeyS") || h.has("ArrowDown")) dy += 1;
    return { dx, dy, boost: h.has("Space") };
  }
}

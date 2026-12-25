export const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** A value that follows its target like something with weight. With `calm` it is simply there. */
export class Spring {
  static calm = false;
  x: number; to: number; private v = 0; private readonly pull: number; private readonly brake: number;
  constructor(x: number, pull = 320, brake = 30) { this.x = this.to = x; this.pull = pull; this.brake = brake; }
  step(dt: number) {
    if (Spring.calm) { this.x = this.to; this.v = 0; return; }
    for (let i = 0; i < 2; i++) { this.v += ((this.pull * (this.to - this.x) - this.brake * this.v) * dt) / 2; this.x += (this.v * dt) / 2; }
  }
  jump(x: number) { this.x = this.to = x; this.v = 0; }
  get moving() { return Math.abs(this.to - this.x) > 0.002 || Math.abs(this.v) > 0.01; }
}

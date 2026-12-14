// Touches on the Mac's screen, as in DuoBook on iPhone and iPad (a port of DuoKit's Trackpad.swift):
// the screen works like a MacBook's trackpad (TrackpadEngine), or you tap where you click
// (DirectTouchEngine). Points are in CSS pixels, times in seconds.

import { Input, ScrollPhase, MouseButton, macKeyCodes as K } from "./duobook.js";

const SLOP = 6;
const HOLD_TO_DRAG = 0.45;
const DOUBLE_TAP = 0.3;
const SWIPE_DISTANCE = 45;

/** Key presses for a shortcut: the modifiers down, the key, the modifiers up. */
function chord(modifiers, key) {
  return [
    ...modifiers.map((m) => Input.key(m, true)),
    Input.key(key, true), Input.key(key, false),
    ...[...modifiers].reverse().map((m) => Input.key(m, false)),
  ];
}

/**
 * What a Mac trackpad's gestures do, as their default keyboard shortcuts (apps can't make real
 * gesture events): three or four fingers up for Mission Control, down for App Exposé, sideways to
 * the next desktop or full-screen app, a three-finger tap to Look Up, four fingers spread for the
 * desktop or pinched for Spotlight.
 */
function gestureEvents(g) {
  switch (g.kind) {
    case "swipe":
      return {
        up: chord([K.ControlLeft], K.ArrowUp),
        down: chord([K.ControlLeft], K.ArrowDown),
        left: chord([K.ControlLeft], K.ArrowRight),
        right: chord([K.ControlLeft], K.ArrowLeft),
      }[g.direction];
    case "tap": return g.fingers === 3 ? chord([K.ControlLeft, K.MetaLeft], K.KeyD) : [];
    case "fourFingerPinch": return g.spread ? chord([], K.F11) : chord([K.MetaLeft], K.Space);
    default: return [];
  }
}

/** Two-finger scrolling with phases, and a glide after the fingers lift. */
class ScrollTracker {
  constructor() { this.active = false; this.velocity = { x: 0, y: 0 }; this.momentum = null; this.lastTime = 0; this.lastTick = 0; }

  move(d, time, emit) {
    const scale = 1.4;
    const dx = d.x * scale, dy = d.y * scale;
    if (!this.active) {
      this.active = true;
      emit(Input.scroll(0, 0, ScrollPhase.began));
      this.velocity = { x: 0, y: 0 };
    }
    const dt = Math.max(time - this.lastTime, 1 / 240);
    if (this.lastTime > 0 && dt < 0.1) {
      this.velocity = { x: this.velocity.x * 0.6 + (dx / dt) * 0.4, y: this.velocity.y * 0.6 + (dy / dt) * 0.4 };
    }
    this.lastTime = time;
    emit(Input.scroll(dx, dy, ScrollPhase.changed));
  }

  end(time, emit, allowMomentum = true) {
    if (!this.active) return;
    this.active = false;
    emit(Input.scroll(0, 0, ScrollPhase.ended));
    const fresh = time - this.lastTime < 0.08;
    if (allowMomentum && fresh && Math.hypot(this.velocity.x, this.velocity.y) > 150) {
      this.momentum = { ...this.velocity };
      this.lastTick = time;
    }
    this.lastTime = 0;
  }

  interrupt(emit) {
    if (this.momentum) { this.momentum = null; emit(Input.scroll(0, 0, ScrollPhase.momentumEnded)); }
  }

  tick(time, emit) {
    const v = this.momentum;
    if (!v) return;
    const dt = Math.min(Math.max(time - this.lastTick, 0), 0.05);
    this.lastTick = time;
    const decay = Math.exp(-dt * 3.2);
    v.x *= decay; v.y *= decay;
    if (Math.hypot(v.x, v.y) < 25) {
      this.momentum = null;
      emit(Input.scroll(0, 0, ScrollPhase.momentumEnded));
      return;
    }
    emit(Input.scroll(v.x * dt, v.y * dt, ScrollPhase.momentum));
  }
}

const centroid = (pts) => ({ x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length });
const spreadAround = (pts, c) => pts.reduce((s, p) => s + Math.hypot(p.x - c.x, p.y - c.y), 0) / pts.length;

/** Two or more fingers: scroll (or a pinch, which does nothing here), three/four-finger swipes. */
class MultiFingerTracker {
  constructor() { this.mode = "undecided"; this.travel = 0; this.fired = false; this.scroll = new ScrollTracker(); }

  beginGesture() { this.mode = "undecided"; this.travel = 0; this.fired = false; }

  fingersChanged(pts, time, emit) {
    const c = centroid(pts);
    this.startCentroid = c; this.lastCentroid = c;
    this.startSpread = spreadAround(pts, c);
    if (pts.length >= 3) {
      if (this.mode === "scroll") this.scroll.end(time, emit, false);
      if (this.mode !== "multi") this.travel = 0;
      this.mode = "multi";
    }
  }

  moved(pts, time, emit, gesture) {
    const c = centroid(pts);
    const spread = spreadAround(pts, c);
    const d = { x: c.x - this.lastCentroid.x, y: c.y - this.lastCentroid.y };
    this.lastCentroid = c;
    if (pts.length >= 3 || this.mode === "multi") {
      this.mode = "multi";
      const v = { x: c.x - this.startCentroid.x, y: c.y - this.startCentroid.y };
      this.travel = Math.max(this.travel, Math.hypot(v.x, v.y));
      if (this.fired) return;
      if (pts.length >= 4 && this.startSpread > 0) {
        const ratio = spread / this.startSpread;
        if (ratio > 1.35 || ratio < 0.72) { this.fired = true; gesture({ kind: "fourFingerPinch", spread: ratio > 1 }); return; }
      }
      if (Math.hypot(v.x, v.y) > SWIPE_DISTANCE) {
        this.fired = true;
        const direction = Math.abs(v.x) > Math.abs(v.y) ? (v.x < 0 ? "left" : "right") : (v.y < 0 ? "up" : "down");
        gesture({ kind: "swipe", fingers: pts.length, direction });
      }
      return;
    }
    if (this.mode === "undecided") {
      // Judge by net movement: fingers report one at a time, so the midpoint zig-zags. In a pinch
      // the spread changes about as fast as the midpoint moves; in a scroll it hardly changes.
      const net = Math.hypot(c.x - this.startCentroid.x, c.y - this.startCentroid.y);
      this.travel = Math.max(this.travel, net);
      const spreadChange = Math.abs(spread - this.startSpread);
      if (spreadChange > 12 && spreadChange > net * 0.75) {
        this.mode = "pinch";
      } else if (net > SLOP && (spreadChange < net * 0.5 || net > SLOP * 4)) {
        this.mode = "scroll";
        this.scroll.move(d, time, emit);
      }
    } else if (this.mode === "scroll") {
      this.travel = Math.max(this.travel, Math.hypot(c.x - this.startCentroid.x, c.y - this.startCentroid.y));
      this.scroll.move(d, time, emit);
    }
  }

  /** The last finger lifted: true if that ended a scroll, a pinch or a gesture. */
  finish(time, emit) {
    switch (this.mode) {
      case "scroll": this.scroll.end(time, emit); return true;
      case "pinch": return true;
      case "multi": return this.fired;
      default: return false;
    }
  }
}

class Engine {
  constructor(emit) {
    this.emit = emit;
    this.touches = new Map();
    this.gestureStart = 0;
    this.maxTouches = 0;
    this.travel = 0;
    this.dragging = false;
    this.multi = new MultiFingerTracker();
    this.gesture = (g) => { for (const e of gestureEvents(g) || []) this.emit(e); };
  }

  /** True while `tick` should keep being called (holding, or a scroll gliding on). */
  get needsTicks() { return this.touches.size > 0 || this.multi.scroll.momentum != null; }
  get points() { return [...this.touches.values()].map((t) => t.last); }

  startGesture(time) {
    this.multi.scroll.interrupt(this.emit);
    this.multi.beginGesture();
    this.gestureStart = time;
    this.maxTouches = 0;
    this.travel = 0;
  }

  track(id, point, time) {
    this.touches.set(id, { start: point, last: point, lastTime: time, speed: 0 });
    this.maxTouches = Math.max(this.maxTouches, this.touches.size);
  }

  /** Two fingers tapped together: a right-click. Three: Look Up. */
  multiTap(duration) {
    if (this.maxTouches === 2 && this.multi.travel <= SLOP * 2 && duration < 0.4) {
      this.emit(Input.button(MouseButton.right, true));
      this.emit(Input.button(MouseButton.right, false));
    } else if (this.maxTouches >= 3 && this.multi.travel < 20 && duration < 0.4) {
      this.gesture({ kind: "tap", fingers: this.maxTouches });
    }
  }

  cancelled(id, time) {
    this.touches.delete(id);
    if (this.touches.size) return;
    if (this.dragging) { this.dragging = false; this.emit(Input.button(MouseButton.left, false)); }
    this.multi.finish(time, this.emit);
    this.maxTouches = 0;
    this.travel = 0;
    this.lastTap = null;
    this.tapDragCandidate = false;
  }
}

/**
 * Like a MacBook's trackpad: one finger moves the pointer (faster the faster it goes), a tap
 * clicks (two quick taps double-click), two fingers tap for a right-click and drag to scroll,
 * hold still (or tap, then touch again) and move to drag, and three or four fingers for the
 * Mac's gestures.
 */
export class TrackpadEngine extends Engine {
  began(id, point, time) {
    if (this.touches.size === 0) {
      this.startGesture(time);
      const tap = this.lastTap;
      this.tapDragCandidate = !!tap && time - tap.time < DOUBLE_TAP && Math.hypot(point.x - tap.point.x, point.y - tap.point.y) < 50;
    }
    this.track(id, point, time);
    if (this.touches.size >= 2) {
      this.tapDragCandidate = false;
      this.multi.fingersChanged(this.points, time, this.emit);
    }
  }

  moved(id, point, time) {
    const t = this.touches.get(id);
    if (!t) return;
    const dx = point.x - t.last.x, dy = point.y - t.last.y;
    const dt = Math.max(time - t.lastTime, 1 / 240);
    t.last = point;
    t.lastTime = time;
    // Speed over about 30 ms rather than one sample's (samples come at uneven times).
    t.speed += (Math.hypot(dx, dy) / dt - t.speed) * (1 - Math.exp(-dt / 0.03));
    if (this.touches.size >= 2) return this.multi.moved(this.points, time, this.emit, this.gesture);
    // Once a second finger has been down, what one finger does next isn't pointing.
    if (this.maxTouches !== 1 && !this.dragging) return;
    this.travel += Math.hypot(dx, dy);
    if (this.travel <= SLOP && !this.dragging) return;
    if (this.tapDragCandidate && !this.dragging) {
      this.tapDragCandidate = false;
      this.dragging = true;
      this.emit(Input.button(MouseButton.left, true));
    }
    const gain = 1.6 * (1 + Math.min(t.speed / 650, 2.5));
    this.emit(Input.moveBy(dx * gain, dy * gain));
  }

  ended(id, point, time) {
    if (!this.touches.delete(id)) return;
    if (this.touches.size >= 2) return this.multi.fingersChanged(this.points, time, this.emit);
    if (this.touches.size) return;
    const duration = time - this.gestureStart;
    let tapped = false;
    if (this.dragging) {
      this.dragging = false;
      this.emit(Input.button(MouseButton.left, false));
    } else if (this.multi.finish(time, this.emit)) {
      // a scroll, pinch or gesture ended
    } else if (this.maxTouches === 1 && this.travel <= SLOP && duration < 0.3) {
      this.emit(Input.button(MouseButton.left, true));
      this.emit(Input.button(MouseButton.left, false));
      tapped = true;
    } else {
      this.multiTap(duration);
    }
    this.lastTap = tapped ? { time, point } : null;
    this.tapDragCandidate = false;
    this.maxTouches = 0;
    this.travel = 0;
  }

  tick(time) {
    if (this.touches.size === 1 && this.maxTouches === 1 && !this.dragging && this.travel <= SLOP && time - this.gestureStart >= HOLD_TO_DRAG) {
      this.dragging = true;
      this.tapDragCandidate = false;
      this.emit(Input.button(MouseButton.left, true));
    }
    this.multi.scroll.tick(time, this.emit);
  }
}

/**
 * Tap exactly where you click: drag to drag, hold for a right-click, two fingers to scroll, and
 * the same three- and four-finger gestures. `map` turns a point into 0…1 across the Mac's picture.
 */
export class DirectTouchEngine extends Engine {
  constructor(emit, map) { super(emit); this.map = map; }

  began(id, point, time) {
    if (this.touches.size === 0) { this.startGesture(time); this.heldConsumed = false; }
    this.track(id, point, time);
    if (this.touches.size >= 2) {
      if (this.dragging) { this.dragging = false; this.emit(Input.button(MouseButton.left, false)); }
      this.multi.fingersChanged(this.points, time, this.emit);
    }
  }

  moved(id, point, time) {
    const t = this.touches.get(id);
    if (!t) return;
    const dx = point.x - t.last.x, dy = point.y - t.last.y;
    t.last = point;
    t.lastTime = time;
    if (this.touches.size >= 2) return this.multi.moved(this.points, time, this.emit, this.gesture);
    if (this.maxTouches !== 1 || this.heldConsumed) return;
    this.travel += Math.hypot(dx, dy);
    if (this.travel <= SLOP) return;
    if (!this.dragging) {
      const s = this.map(t.start);
      this.dragging = true;
      this.emit(Input.moveTo(s.x, s.y));
      this.emit(Input.button(MouseButton.left, true));
    }
    const p = this.map(point);
    this.emit(Input.moveTo(p.x, p.y));
  }

  ended(id, point, time) {
    const t = this.touches.get(id);
    if (!t) return;
    this.touches.delete(id);
    if (this.touches.size >= 2) return this.multi.fingersChanged(this.points, time, this.emit);
    if (this.touches.size) return;
    const duration = time - this.gestureStart;
    if (this.dragging) {
      this.dragging = false;
      const p = this.map(point);
      this.emit(Input.moveTo(p.x, p.y));
      this.emit(Input.button(MouseButton.left, false));
    } else if (this.multi.finish(time, this.emit)) {
      // a scroll, pinch or gesture ended
    } else if (this.maxTouches === 1 && !this.heldConsumed && this.travel <= SLOP && duration < 0.5) {
      const p = this.map(t.start);
      this.emit(Input.moveTo(p.x, p.y));
      this.emit(Input.button(MouseButton.left, true));
      this.emit(Input.button(MouseButton.left, false));
    } else {
      this.multiTap(duration);
    }
    this.maxTouches = 0;
    this.travel = 0;
  }

  tick(time) {
    if (this.touches.size === 1 && this.maxTouches === 1 && !this.dragging && !this.heldConsumed && this.travel <= SLOP && time - this.gestureStart >= 0.6) {
      const t = [...this.touches.values()][0];
      const p = this.map(t.start);
      this.heldConsumed = true;
      this.emit(Input.moveTo(p.x, p.y));
      this.emit(Input.button(MouseButton.right, true));
      this.emit(Input.button(MouseButton.right, false));
    }
    this.multi.scroll.tick(time, this.emit);
  }
}

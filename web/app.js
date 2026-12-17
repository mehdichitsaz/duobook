// DuoBook on the web: pair this browser with a Mac (approved on the iPhone, which scans this page's
// QR code, or with a code from DuoBook Host), keep the Macs it knows, and show one: its screen, with
// keyboard, mouse, touch, sound and microphone.

import { DuoConnection, MessageType, Input, ScrollPhase, MouseButton, readVideoFrame, avcConfig, macKeyCodes,
         describeFailure, b64, unb64, dc } from "./duobook.js";
import { drawQR } from "./qr.js";
import { t } from "./text.js";
import { TrackpadEngine, DirectTouchEngine } from "./touch.js";

const params = new URLSearchParams(location.search);
// DuoBook's relay, through its TLS front (Caddy, port 443). ?relay= points somewhere else, for tests.
const RELAY_URL = params.get("relay") || "wss://relay.getduobook.com/ws";
const STORE_KEY = "duobook.web.v1";
const $ = (id) => document.getElementById(id);

// MARK: What this browser remembers (only here, in this browser's storage)

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY));
    if (saved && saved.deviceID) return saved;
  } catch { /* nothing saved yet */ }
  return { deviceID: "web-" + dc.hex(dc.randomBytes(16)), name: guessName(), macs: [] };
}
const store = load();
const save = () => localStorage.setItem(STORE_KEY, JSON.stringify(store));
// iPads named before the page told them apart from Macs.
if (store.name === "Safari on Mac" && guessName() !== store.name) { store.name = guessName(); save(); }
// Macs paired just this once: only in this page, never saved; the Mac forgets this browser when
// the session ends.
let onceMacs = [];

function guessName() {
  const ua = navigator.userAgent;
  if (/Tesla/i.test(ua)) return "Tesla";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  // Safari on iPad says it's a Mac; a touch screen gives it away (no Mac has one).
  const iPad = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const system = /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "Chromebook" : /Android/.test(ua) ? "Android"
    : /iPhone/.test(ua) ? "iPhone" : iPad ? "iPad" : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  return system ? t("{browser} on {system}", { browser, system }) : browser;
}

// MARK: Screens

function show(screen) {
  for (const el of document.querySelectorAll("main[data-screen]")) el.hidden = el.dataset.screen !== screen;
  document.body.dataset.screen = screen;
}

function home(message, lock = false) {
  disconnectQuietly(lock);
  $("home-message").textContent = message || "";
  $("home-message").hidden = !message;
  const list = $("mac-list");
  list.replaceChildren();
  const macs = [...onceMacs, ...store.macs];
  for (const mac of macs) {
    const row = document.createElement("li");
    row.className = "mac-row";
    const name = document.createElement("button");
    name.className = "mac-connect";
    name.innerHTML = `<span class="mac-icon" aria-hidden="true"></span><span></span>`;
    name.lastChild.textContent = mac.hostName;
    if (mac.once) {
      const once = document.createElement("span");
      once.className = "mac-once";
      once.textContent = t("Just this once");
      name.append(once);
    }
    name.onclick = () => connect(mac);
    const remove = document.createElement("button");
    remove.className = "mac-remove";
    remove.textContent = t("Remove");
    remove.onclick = () => {
      if (!mac.once && !confirm(t("Remove “{mac}” from this browser? To use it here again, pair it again.", { mac: mac.hostName }))) return;
      onceMacs = onceMacs.filter((m) => m.hostID !== mac.hostID);
      store.macs = store.macs.filter((m) => m.hostID !== mac.hostID);
      save(); home();
    };
    row.append(name, remove);
    list.append(row);
  }
  $("macs-section").hidden = macs.length === 0;
  $("pair-title").textContent = macs.length ? t("Add a Mac") : t("Use your Mac in this browser");
  $("browser-name").value = store.name;
  show("home");
  startQR();
}

/** A pairing answer from the Mac (either way): remember the Mac (or keep it in this page only), then connect. */
function paired(result) {
  if (!result.accepted) return home(result.reason || t("Pairing was declined on the Mac."));
  const mac = { hostID: result.hostID, hostName: result.hostName, secret: result.secret };
  if (result.once) {
    // The Mac keeps one pairing per browser: this one replaced any remembered one.
    mac.once = true;
    onceMacs = [mac, ...onceMacs.filter((m) => m.hostID !== mac.hostID)];
    store.macs = store.macs.filter((m) => m.hostID !== mac.hostID);
    save();
  } else {
    store.macs = [mac, ...store.macs.filter((m) => m.hostID !== mac.hostID)];
    onceMacs = onceMacs.filter((m) => m.hostID !== mac.hostID);
    save();
  }
  $("pair-code").value = "";
  connect(mac);
}

// MARK: Pairing from the iPhone (it scans this QR code)

const QR_LIFETIME = 10 * 60 * 1000;
let qr = null;

const b64url = (bytes) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const browserName = () => (($("browser-name").value || "").trim() || store.name || guessName()).slice(0, 40);

/**
 * Shows a fresh QR code: duobook://browser?t=<token>&n=<name>. The iPhone that scans it tells its
 * Mac, which joins the relay room made from the token and finishes pairing with this page; the
 * token is also the handshake's key, so only this page and that Mac can. A new code every 10 minutes.
 */
function startQR() {
  stopQR();
  if (session) return;
  const token = dc.randomBytes(32);
  const name = browserName();
  try {
    drawQR($("pair-qr"), `duobook://browser?t=${b64url(token)}&n=${encodeURIComponent(name)}`, 280);
  } catch {
    return;
  }
  const link = `duobook://browser?t=${b64url(token)}&n=${encodeURIComponent(name)}`;
  qr = { token, name, link, room: dc.qrRoom(token), expires: Date.now() + QR_LIFETIME, conn: null, retry: null };
  $("qr-status").textContent = t("Waiting for your iPhone…");
  waitForMac(qr);
}

function stopQR() {
  if (!qr) return;
  const q = qr;
  qr = null;
  clearTimeout(q.retry);
  q.conn?.close();
}

/** Waits at the relay for the Mac (the relay holds each try for a minute), trying again until the code runs out. */
function waitForMac(q) {
  if (qr !== q) return;
  if (Date.now() > q.expires) return startQR();
  const conn = new DuoConnection({ relayURL: RELAY_URL, room: q.room, mode: "pair", deviceID: store.deviceID,
                                   deviceName: q.name, psk: q.token });
  q.conn = conn;
  conn.onOpen = () => { if (qr === q) $("qr-status").textContent = t("Approved on your iPhone. Connecting…"); };
  conn.onMessage = (type, payload) => {
    if (type !== MessageType.pairingResult || qr !== q) return;
    const result = JSON.parse(new TextDecoder().decode(payload));
    stopQR();
    paired(result);
  };
  conn.onClose = (reason) => {
    if (qr !== q) return;
    q.conn = null;
    // The relay let the wait run out (or dropped it): just wait again. Anything else, say why.
    const again = reason === "offline" || reason === "timeout" || reason === "closed";
    if (!again) $("qr-status").textContent = describeFailure(reason);
    q.retry = setTimeout(() => {
      if (qr === q && !again) $("qr-status").textContent = t("Waiting for your iPhone…");
      waitForMac(q);
    }, again ? (reason === "closed" ? 2000 : 300) : 4000);
  };
  conn.start();
}

// MARK: Pairing

let pairing = null;

function startPairing(event) {
  event.preventDefault();
  const code = $("pair-code").value.replace(/\D/g, "");
  if (code.length !== 8) {
    $("pair-error").textContent = t("The code has 8 digits. It’s in DuoBook Host on your Mac: Use in a Browser.");
    return;
  }
  store.name = browserName();
  save();
  stopQR();
  $("pair-error").textContent = "";
  $("pair-compare").textContent = "…";
  $("pair-status").textContent = t("Finding your Mac…");
  show("pairing");
  pairing = new DuoConnection({ relayURL: RELAY_URL, room: dc.pairingRoom(code), mode: "pair",
                                deviceID: store.deviceID, deviceName: store.name, psk: null });
  pairing.onCode = (sas) => {
    $("pair-compare").textContent = `${sas.slice(0, 3)} ${sas.slice(3)}`;
    $("pair-status").textContent = t("Your Mac shows a code too. If it’s the same, click Pair on the Mac.");
  };
  pairing.onMessage = (type, payload) => {
    if (type !== MessageType.pairingResult) return;
    const result = JSON.parse(new TextDecoder().decode(payload));
    const done = pairing;
    pairing = null;
    done.close();
    paired(result);
  };
  pairing.onClose = (reason) => {
    if (!pairing) return;
    pairing = null;
    home(reason === "offline"
      ? t("No Mac is showing that code. Check the code in DuoBook Host (Use in a Browser), and that it hasn’t run out.")
      : describeFailure(reason));
  };
  pairing.start();
}

// MARK: A session

let session = null;

/** `lock`: lock the Mac as the session ends (Disconnect, or leaving the page), if that's on. */
function disconnectQuietly(lock = false) {
  stopQR();
  if (pairing) { const p = pairing; pairing = null; p.close(); }
  if (session) { const s = session; session = null; s.end(lock && store.lockOnDisconnect !== false); }
  menu.close();
  switcher.clear();
}

function connect(mac) {
  disconnectQuietly();
  if (!("VideoDecoder" in window)) {
    return home(t("This browser can’t show your Mac’s screen: it doesn’t have WebCodecs video. Try a recent Chrome, Edge or Safari."));
  }
  $("session-title").textContent = mac.hostName;
  $("session-status").textContent = t("Connecting to {mac}…", { mac: mac.hostName });
  $("session-status").dataset.connecting = "1";
  $("session-status").hidden = false;
  show("session");
  sound.unlock();
  session = new Session(mac);
}

class Session {
  constructor(mac) {
    this.mac = mac;
    this.canvas = $("screen");
    this.context = this.canvas.getContext("2d");
    this.decoder = null;
    this.waitingForKeyframe = true;
    this.lastKeyframeAsk = 0;
    this.conn = new DuoConnection({ relayURL: RELAY_URL, room: dc.roomID(mac.hostID), mode: "session",
                                    deviceID: store.deviceID, deviceName: store.name, psk: unb64(mac.secret) });
    this.conn.onOpen = () => this.opened();
    this.conn.onMessage = (type, payload) => this.message(type, payload);
    this.conn.onClose = (reason) => this.closed(reason);
    this.conn.start();
    this.input = new InputHandler(this);
  }

  clientInfo() {
    const box = this.canvas.parentElement.getBoundingClientRect();
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    return { deviceName: store.name, viewportWidth: Math.round(box.width * scale), viewportHeight: Math.round(box.height * scale),
             path: "relay", quality: store.quality || "auto", audio: sound.wanted(), clipboard: false, appVersion: "web-1.2",
             frameRate: store.frameRate || "fps60", maxFPS: store.frameRate === "fps30" ? 30 : 60, localPointer: false,
             audioCodecs: ["opus"], displayID: this.displayID ?? undefined,
             phoneShape: store.fill === true, largerText: store.largerText === true,
             microphone: microphone.offered(this) || undefined };
  }

  /** Tells the Mac about a change made in ⋯ (or the window's new size). */
  sendSettings() {
    if (this.conn) this.conn.sendJSON(MessageType.settings, this.clientInfo());
  }

  opened() {
    this.conn.sendJSON(MessageType.clientHello, this.clientInfo());
    this.pinger = setInterval(() => this.conn.send(MessageType.ping, new Uint8Array(8)), 2000);
    this.resizeObserver = new ResizeObserver(() => {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => this.sendSettings(), 400);
    });
    this.resizeObserver.observe(this.canvas.parentElement);
  }

  message(type, payload) {
    switch (type) {
      case MessageType.hostInfo: {
        const info = JSON.parse(new TextDecoder().decode(payload));
        this.hostInfo = info;
        if (info.displayID != null) this.displayID = info.displayID;
        menu.update();
        switcher.update();
        $("session-title").textContent = info.hostName;
        if (info.locked) this.notice(t("Your Mac is locked. Type its password here to unlock it."));
        else if (info.screenRecordingGranted === false) this.notice(t("DuoBook Host needs Screen Recording on your Mac before its screen can show here."));
        break;
      }
      case MessageType.videoFrame: this.video(readVideoFrame(payload)); break;
      case MessageType.audioConfig: sound.configure(JSON.parse(new TextDecoder().decode(payload))); break;
      case MessageType.audioPacket: sound.packet(payload); break;
      case MessageType.microphoneWanted: microphone.wanted(payload[0] === 1); break;
      case MessageType.keyboardLayout: this.keyboard = JSON.parse(new TextDecoder().decode(payload)); menu.update(); break;
      case MessageType.spaces: {
        // Space IDs are kept as text: macOS's numbers can be bigger than JavaScript's exact ones.
        const text = new TextDecoder().decode(payload).replace(/("(?:id|current)"\s*:\s*)(\d+)/g, '$1"$2"');
        this.spaces = JSON.parse(text);
        switcher.update();
        break;
      }
      case MessageType.clipboard: menu.copied(new TextDecoder().decode(payload)); break;
      case MessageType.macNotice: {
        const notice = JSON.parse(new TextDecoder().decode(payload));
        if (notice.prompt) this.notice("macOS is asking something on your Mac’s own screen that only a click there can answer.");
        else if (notice.waking) this.notice(t("Your Mac is waking up…"));
        else this.notice(null);
        break;
      }
      case MessageType.bye: {
        try { this.byeReason = JSON.parse(new TextDecoder().decode(payload)).reason; } catch { /* no reason */ }
        break;
      }
      default: break;
    }
  }

  notice(text) {
    clearTimeout(this.flashTimer);
    $("session-status").textContent = text || "";
    delete $("session-status").dataset.connecting;
    $("session-status").hidden = !text;
  }

  /** A short note that goes away by itself ("Pasted on your Mac"). */
  flash(text) {
    this.notice(text);
    this.flashTimer = setTimeout(() => this.notice(null), 1800);
  }

  video(frame) {
    if (frame.isKeyframe && frame.sets.length) {
      const config = avcConfig(frame.sets);
      const key = config && config.codec + b64(config.description);
      if (config && key !== this.configKey) {
        this.configKey = key;
        this.decoder?.close();
        this.decoder = new VideoDecoder({ output: (f) => this.draw(f), error: () => this.decoderFailed() });
        this.decoder.configure({ codec: config.codec, description: config.description, optimizeForLatency: true });
      }
      this.waitingForKeyframe = false;
    }
    if (!this.decoder || this.waitingForKeyframe || this.decoder.state !== "configured") return this.askForKeyframe();
    // Falling behind (a slow car computer): skip to the next keyframe rather than lag further.
    if (this.decoder.decodeQueueSize > 6 && !frame.isKeyframe) { this.waitingForKeyframe = true; return this.askForKeyframe(); }
    try {
      this.decoder.decode(new EncodedVideoChunk({ type: frame.isKeyframe ? "key" : "delta", timestamp: frame.timestamp, data: frame.payload }));
    } catch {
      this.decoderFailed();
    }
  }

  draw(videoFrame) {
    const w = videoFrame.displayWidth, h = videoFrame.displayHeight;
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.context.drawImage(videoFrame, 0, 0, w, h);
    videoFrame.close();
    if (!this.shown) {
      this.shown = true;
      if ($("session-status").dataset.connecting) this.notice(null);
    }
  }

  decoderFailed() {
    this.configKey = null;
    try { this.decoder?.close(); } catch { /* closed already */ }
    this.decoder = null;
    this.waitingForKeyframe = true;
    this.askForKeyframe();
  }

  askForKeyframe() {
    const now = performance.now();
    if (now - this.lastKeyframeAsk < 500) return;
    this.lastKeyframeAsk = now;
    this.conn.send(MessageType.requestKeyframe);
  }

  /** Where the Mac's picture is inside the canvas box (it keeps its shape). */
  pictureRect() {
    const box = this.canvas.getBoundingClientRect();
    const w = this.canvas.width || 16, h = this.canvas.height || 10;
    const scale = Math.min(box.width / w, box.height / h);
    const pw = w * scale, ph = h * scale;
    return { left: box.left + (box.width - pw) / 2, top: box.top + (box.height - ph) / 2, width: pw, height: ph };
  }

  send(bytes) { this.conn.send(MessageType.input, bytes); }

  /** Presses keys together, like a shortcut: `["MetaLeft", "Space"]`. */
  press(names) {
    const codes = names.map((k) => macKeyCodes[k]);
    for (const c of codes) this.send(Input.key(c, true));
    for (const c of codes.reverse()) this.send(Input.key(c, false));
  }

  /** `lock`: press ⌃⌘Q first (Lock Screen), as the app's Lock button does. */
  end(lock = false) {
    this.ended = true;
    this.input.stop();
    this.send(Input.releaseAll());
    if (lock) this.press(["ControlLeft", "MetaLeft", "KeyQ"]);
    this.conn.close();
    this.cleanup();
  }

  cleanup() {
    clearInterval(this.pinger);
    sound.stop();
    microphone.wanted(false);
    // Just this once: the Mac forgets this browser when the session ends, so this page does too.
    if (this.mac.once) onceMacs = onceMacs.filter((m) => m.hostID !== this.mac.hostID);
    this.resizeObserver?.disconnect();
    try { this.decoder?.close(); } catch { /* closed already */ }
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  closed(reason) {
    this.input.stop();
    this.cleanup();
    if (this.ended || session !== this) return;
    session = null;
    // The Mac forgot this browser (removed there or on the iPhone, or unused for 30 days): so does this page.
    if (reason === "rejected" || /removed/i.test(this.byeReason || "")) {
      store.macs = store.macs.filter((m) => m.hostID !== this.mac.hostID);
      onceMacs = onceMacs.filter((m) => m.hostID !== this.mac.hostID);
      save();
      return home(t("{mac} doesn’t let this browser in anymore (it was removed there, or not used for 30 days). To use it here again, pair again.", { mac: this.mac.hostName }));
    }
    if (this.byeReason && this.byeReason !== "bye") return home(`${this.mac.hostName}: ${this.byeReason}`);
    if (this.mac.once && this.shown) return home(t("The connection to {mac} ended. It was just this once: to use it here again, pair again.", { mac: this.mac.hostName }));
    home(this.shown ? t("The connection to {mac} ended.", { mac: this.mac.hostName }) : describeFailure(reason));
  }
}

// MARK: Keyboard, mouse and touch

class InputHandler {
  constructor(session) {
    this.session = session;
    this.surface = $("surface");
    this.keyboard = $("keyboard-input");
    this.down = new Set();
    this.listeners = [];
    const on = (target, type, fn, options) => { target.addEventListener(type, fn, options); this.listeners.push([target, type, fn, options]); };
    on(window, "keydown", (e) => this.key(e, true));
    on(window, "keyup", (e) => this.key(e, false));
    on(window, "blur", () => this.releaseAll());
    on(document, "visibilitychange", () => { if (document.hidden) this.releaseAll(); });
    on(this.surface, "pointerdown", (e) => this.pointer(e, "down"));
    on(this.surface, "pointermove", (e) => this.pointer(e, "move"));
    on(this.surface, "pointerup", (e) => this.pointer(e, "up"));
    on(this.surface, "pointercancel", (e) => this.pointer(e, "cancel"));
    on(this.surface, "contextmenu", (e) => e.preventDefault());
    on(this.surface, "wheel", (e) => this.wheel(e), { passive: false });
    on(this.keyboard, "input", (e) => this.typed(e));
  }

  stop() {
    for (const [target, type, fn, options] of this.listeners) target.removeEventListener(type, fn, options);
    this.listeners = [];
  }

  send(bytes) { this.session.send(bytes); }

  releaseAll() {
    this.down.clear();
    this.send(Input.releaseAll());
  }

  normalized(e) {
    const r = this.session.pictureRect();
    if (!(r.width > 0 && r.height > 0)) return { x: 0.5, y: 0.5 };
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  }

  key(e, down) {
    if (document.body.dataset.screen !== "session") return;
    if (e.target === $("browser-name")) return;
    // Keys in ⋯ work its menus; Escape closes it.
    if (!$("more-menu").hidden) {
      if (down && e.key === "Escape") { e.preventDefault(); menu.close(); }
      if (e.target.closest?.("#more-menu") || e.key === "Escape") return;
    }
    const code = macKeyCodes[e.code];
    // On-screen keyboards (a car's, a tablet's) often don't say which key: their text comes
    // through the hidden field's input event instead.
    if (code === undefined || e.isComposing) return;
    e.preventDefault();
    if (down && e.repeat && this.down.has(code)) { this.send(Input.key(code, true)); return; }
    if (down) this.down.add(code); else this.down.delete(code);
    this.send(Input.key(code, down));
  }

  typed(e) {
    const field = this.keyboard;
    if (e.inputType === "deleteContentBackward") this.tap(macKeyCodes.Backspace);
    else if (e.inputType === "insertLineBreak") this.tap(macKeyCodes.Enter);
    else if (e.data) this.send(Input.text(e.data));
    field.value = "";
  }

  tap(code) { this.send(Input.key(code, true)); this.send(Input.key(code, false)); }

  wheel(e) {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    // Like the Mac's: content follows the fingers (a browser's deltas point the other way).
    this.send(Input.scroll(-e.deltaX * unit, -e.deltaY * unit, ScrollPhase.none));
  }

  pointer(e, phase) {
    if (e.pointerType === "touch") return this.touch(e, phase);
    const p = this.normalized(e);
    if (phase === "down") this.surface.setPointerCapture(e.pointerId);
    this.queueMove(p);
    if (phase === "down" || phase === "up") {
      this.flushMove();
      const button = e.button === 2 ? MouseButton.right : e.button === 1 ? MouseButton.middle : MouseButton.left;
      this.send(Input.button(button, phase === "down"));
    }
    if (phase === "down") e.preventDefault();
  }

  // Mouse moves go once a frame, the latest one.
  queueMove(p) {
    this.pendingMove = p;
    if (!this.moveScheduled) {
      this.moveScheduled = true;
      requestAnimationFrame(() => this.flushMove());
    }
  }

  flushMove() {
    this.moveScheduled = false;
    if (!this.pendingMove) return;
    this.send(Input.moveTo(this.pendingMove.x, this.pendingMove.y));
    this.pendingMove = null;
  }

  /**
   * Touches on the Mac's screen go to a touch engine (touch.js): like a MacBook's trackpad by
   * default, or tap where you click (⋯ → Touch Screen), as in the app.
   */
  engine() {
    const mode = store.touchMode === "direct" ? "direct" : "trackpad";
    if (this.engineMode !== mode) {
      this.engineMode = mode;
      const emit = (bytes) => this.send(bytes);
      this.touchEngine = mode === "direct"
        ? new DirectTouchEngine(emit, (p) => this.normalized({ clientX: p.x, clientY: p.y }))
        : new TrackpadEngine(emit);
    }
    return this.touchEngine;
  }

  touch(e, phase) {
    e.preventDefault();
    const engine = this.engine();
    const time = performance.now() / 1000;
    const point = { x: e.clientX, y: e.clientY };
    if (phase === "down") {
      this.surface.setPointerCapture(e.pointerId);
      engine.began(e.pointerId, point, time);
    } else if (phase === "move") {
      // Every sample since the last event: smoother pointing on fast screens.
      const samples = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      if (samples.length > 1) for (const c of samples) engine.moved(e.pointerId, { x: c.clientX, y: c.clientY }, c.timeStamp / 1000);
      else engine.moved(e.pointerId, point, time);
    } else if (phase === "up") {
      engine.ended(e.pointerId, point, time);
    } else {
      engine.cancelled(e.pointerId, time);
    }
    this.ticking();
  }

  /** Holding to drag, and a scroll's glide, need the engine called each frame. */
  ticking() {
    if (this.tickScheduled || !this.touchEngine?.needsTicks) return;
    this.tickScheduled = true;
    requestAnimationFrame(() => {
      this.tickScheduled = false;
      if (!this.touchEngine || this.session !== session) return;
      this.touchEngine.tick(performance.now() / 1000);
      this.ticking();
    });
  }

}

// MARK: ⋯

/**
 * The ⋯ menu: what the app's ⋯ menu has that a browser can do. Copy and Paste, the Mac's display,
 * Fill Screen (the Mac's desktop shaped like this window), Larger Text, quality, frame rate and the
 * Mac's keyboard language. What the Mac can't do (an older DuoBook Host, one display) isn't shown.
 */
class MoreMenu {
  constructor() {
    this.el = $("more-menu");
    this.button = $("more");
    this.button.addEventListener("click", (e) => { e.stopPropagation(); this.el.hidden ? this.open() : this.close(); });
    document.addEventListener("pointerdown", (e) => {
      if (!this.el.hidden && !this.el.contains(e.target) && e.target !== this.button) this.close();
    }, true);
    for (const b of this.el.querySelectorAll("[data-keys]")) {
      b.addEventListener("click", () => session?.press(b.dataset.keys.split(" ")));
    }
    $("m-copy").addEventListener("click", () => this.copy());
    $("m-paste").addEventListener("click", () => this.paste());
    $("m-display").addEventListener("change", (e) => {
      if (!session) return;
      session.displayID = Number(e.target.value);
      session.sendSettings();
      switcher.update();
    });
    $("m-fill").addEventListener("change", (e) => { store.fill = e.target.checked; this.changed(); });
    $("m-larger").addEventListener("change", (e) => { store.largerText = e.target.checked; this.changed(); });
    $("m-quality").addEventListener("change", (e) => { store.quality = e.target.value; this.changed(); });
    $("m-touch").addEventListener("change", (e) => { store.touchMode = e.target.value; save(); this.update(); });
    $("m-fps").addEventListener("change", (e) => { store.frameRate = e.target.value; this.changed(); });
    $("m-mic").addEventListener("change", (e) => microphone.turn(e.target.checked));
    $("m-lock").addEventListener("change", (e) => { store.lockOnDisconnect = e.target.checked; save(); });
    $("m-keyboard").addEventListener("change", (e) => {
      if (session && session.conn) session.conn.send(MessageType.selectInputSource, new TextEncoder().encode(e.target.value));
    });
  }

  open() {
    this.update();
    // Right under the bar, however many lines it takes on a narrow screen.
    const below = document.querySelector(".web-bar").getBoundingClientRect().bottom + 6;
    this.el.style.top = `${below}px`;
    this.el.style.maxHeight = `calc(100% - ${below + 8}px)`;
    this.el.hidden = false;
    this.button.setAttribute("aria-expanded", "true");
  }

  close() {
    this.el.hidden = true;
    this.button.setAttribute("aria-expanded", "false");
  }

  /** Saved for next time in this browser, and sent to the Mac now. */
  changed() {
    save();
    if (session) session.sendSettings();
  }

  /** Shows what the Mac can do and what's chosen now. */
  update() {
    const info = session?.hostInfo || {};
    const displays = info.displays || [];
    $("m-display-row").hidden = displays.length < 2;
    const display = $("m-display");
    display.replaceChildren(...displays.map((d) => {
      const o = document.createElement("option");
      o.value = String(d.id);
      o.textContent = d.name;
      return o;
    }));
    if (session?.displayID != null) display.value = String(session.displayID);
    // The Mac says null when it can't (several displays shown, an older Host).
    $("m-fill-row").hidden = info.phoneShape == null;
    $("m-fill").checked = store.fill === true;
    $("m-larger-row").hidden = !(info.largerText != null || info.phoneShape === true);
    $("m-larger").checked = store.largerText === true;
    $("m-quality").value = store.quality || "auto";
    $("m-touch").value = store.touchMode === "direct" ? "direct" : "trackpad";
    $("m-touch-note").textContent = store.touchMode === "direct" ? t("Tap exactly where you want to click") : t("Move the pointer like on a MacBook’s trackpad");
    $("m-fps").value = store.frameRate || "fps60";
    $("m-lock").checked = store.lockOnDisconnect !== false;
    // The Mac says null before DuoBook Host 2.1, and false until DuoBook Microphone is set up on it.
    $("m-mic-row").hidden = !microphone.supported || info.microphone == null;
    $("m-mic").disabled = info.microphone === false;
    $("m-mic").checked = info.microphone === true && microphone.offered(session);
    $("m-mic-note").textContent = info.microphone === false
      ? t("In DuoBook Host on your Mac, open Screen & Privacy and click Set Up next to “iPhone microphone”. Your Mac asks for its password, only this once.")
      : t("Lets apps on your Mac hear you. It’s only on while one is listening.");
    const keyboard = session?.keyboard;
    const sources = keyboard?.sources || [];
    $("m-keyboard-row").hidden = sources.length < 2;
    $("m-keyboard").replaceChildren(...sources.map((src) => {
      const o = document.createElement("option");
      o.value = src.id;
      o.textContent = src.name;
      return o;
    }));
    if (keyboard) $("m-keyboard").value = keyboard.id;
    $("m-copy").hidden = info.copy !== true;
  }

  /**
   * Copies what's selected on the Mac (it presses ⌘C there and sends the text back) to this
   * device's clipboard. The clipboard is written inside the tap, as browsers require, with the
   * text still on its way.
   */
  copy() {
    if (!session || !session.conn) return;
    const text = new Promise((resolve, reject) => {
      this.waiting = { resolve, reject };
      setTimeout(() => { if (this.waiting) { this.waiting = null; reject(new Error("timeout")); } }, 4000);
    });
    session.conn.send(MessageType.copy, new Uint8Array(0));
    let written;
    if (navigator.clipboard && window.ClipboardItem) {
      written = navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })]);
    } else if (navigator.clipboard) {
      written = text.then((t) => navigator.clipboard.writeText(t));
    } else {
      written = Promise.reject(new Error("no clipboard"));
    }
    written.then(() => session?.flash(t("Copied from your Mac")), () => {
      text.then(() => session?.flash(t("This browser didn’t allow copying.")), () => {});
    });
    this.close();
  }

  /** The Mac's answer to Copy. Empty: nothing was selected. */
  copied(text) {
    const waiting = this.waiting;
    this.waiting = null;
    if (!waiting) return;
    if (text) waiting.resolve(text);
    else { waiting.reject(new Error("empty")); session?.flash(t("Nothing is selected on your Mac.")); }
  }

  /** Puts this device's clipboard on the Mac's and presses ⌘V there. */
  async paste() {
    this.close();
    if (!session || !session.conn) return;
    let text;
    try { text = await navigator.clipboard.readText(); } catch { return session.flash(t("This browser didn’t allow pasting.")); }
    if (!text) return session.flash(t("The clipboard is empty."));
    session.conn.send(MessageType.clipboard, new TextEncoder().encode(text));
    // Give the Mac a moment to take the new clipboard before pasting it.
    setTimeout(() => {
      if (!session) return;
      session.send(Input.key(macKeyCodes.MetaLeft, true));
      session.send(Input.key(macKeyCodes.KeyV, true));
      session.send(Input.key(macKeyCodes.KeyV, false));
      session.send(Input.key(macKeyCodes.MetaLeft, false));
      session.flash(t("Pasted on your Mac"));
    }, 250);
  }
}

// MARK: Displays and desktops

/**
 * Tabs under the bar, as the app's displays row and spaces bar: the Mac's displays (and All
 * Displays) when it has more than one, then the shown display's desktops and full-screen apps in
 * Mission Control's order. The one showing is outlined; tap another to go there.
 */
class Switcher {
  constructor() { this.el = $("switcher"); }

  update() {
    const info = session?.hostInfo || {};
    const displays = info.displays || [];
    const spaces = session?.spaces?.spaces || [];
    const tabs = [];
    if (displays.length > 1) {
      const all = displays.find((d) => d.id === ALL_DISPLAYS);
      for (const d of [...(all ? [all] : []), ...displays.filter((d) => d.id !== ALL_DISPLAYS)]) {
        tabs.push(this.tab(d.id === ALL_DISPLAYS ? t("All Displays") : d.name, session.displayID === d.id, () => {
          session.displayID = d.id;
          session.spaces = null;
          session.sendSettings();
          this.update();
          menu.update();
        }));
      }
      if (spaces.length > 1) { const gap = document.createElement("span"); gap.className = "web-switcher-gap"; tabs.push(gap); }
    }
    if (spaces.length > 1) {
      // Two windows of one app full screen go by their titles.
      const names = spaces.map((sp) => sp.desktop != null ? t("Desktop {n}", { n: sp.desktop }) : sp.name || t("Full Screen"));
      spaces.forEach((sp, i) => {
        const twin = sp.desktop == null && names.filter((n) => n === names[i]).length > 1;
        tabs.push(this.tab(twin && sp.title ? sp.title : names[i], sp.id === session.spaces.current, () => {
          session.conn.send(MessageType.showSpace, new TextEncoder().encode(String(sp.id)));
          // Outlined at once; the Mac's next list confirms it.
          session.spaces.current = sp.id;
          this.update();
        }));
      });
    }
    this.el.replaceChildren(...tabs);
    const show = tabs.length > 0;
    if (this.el.hidden === show) this.el.hidden = !show;
    this.el.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  tab(label, current, action) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.title = label;
    b.dir = "auto";   // a window title in Arabic or Hebrew reads from the right
    b.setAttribute("aria-current", current ? "true" : "false");
    b.addEventListener("click", action);
    return b;
  }

  clear() { this.el.replaceChildren(); this.el.hidden = true; }
}

// MARK: Sound

/**
 * Plays the Mac's sound. DuoBook Host sends Opus to browsers (they ask for it in `audioCodecs`):
 * each packet is a u64 send time, then one Opus packet of 20 ms. WebCodecs decodes it and Web Audio
 * plays it through a small jitter buffer: after running dry it saves up `startLatency` before
 * playing again, and when it is more than `maxLatency` behind it drops packets until it catches up,
 * so the sound stays close to the picture over the relay's uneven arrival.
 */
class SoundPlayer {
  constructor() {
    this.startLatency = 0.08;
    this.maxLatency = 0.3;
    this.supported = false;
    this.ready = ("AudioDecoder" in window) && ("AudioContext" in window || "webkitAudioContext" in window)
      ? AudioDecoder.isConfigSupported({ codec: "opus", sampleRate: 48000, numberOfChannels: 2 })
          .then((r) => { this.supported = !!r.supported; }).catch(() => {})
      : Promise.resolve();
    this.ready.then(() => this.updateButton());
  }

  /** Sound is on unless turned off here (remembered in this browser), and the browser can play it. */
  wanted() { return this.supported && store.sound !== false; }

  /** Makes or wakes the AudioContext; browsers allow that only during a click, a tap or a key. */
  unlock() {
    if (!this.wanted()) return;
    // Safari on iPhone and iPad plays web sound as "ambient" sound, which Silent Mode mutes: the
    // Mac's sound is what you came for, like a video's.
    // With the microphone on, "playback" would silence it.
    setAudioSession(microphone.busy ? "play-and-record" : "playback");
    if (!this.ctx) {
      const Context = window.AudioContext || window.webkitAudioContext;
      try { this.ctx = new Context({ sampleRate: 48000, latencyHint: "interactive" }); } catch { this.ctx = new Context(); }
      this.gain = this.ctx.createGain();
      this.gain.connect(this.ctx.destination);
    }
    // "suspended" until a tap; "interrupted" on iPhone and iPad after a call, Siri or another app's sound.
    if (this.ctx.state !== "running" && this.ctx.state !== "closed") this.ctx.resume().catch(() => {});
    // Safari on iPhone and iPad starts sound for good only once something plays during the tap.
    if (!this.primed) {
      this.primed = true;
      const source = this.ctx.createBufferSource();
      source.buffer = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
      source.connect(this.ctx.destination);
      source.start(0);
    }
  }

  configure(config) {
    this.closeDecoder();
    this.config = config.codec === "opus" && this.supported ? config : null;
    this.openDecoder();
  }

  /** A decoder for the Mac's sound; made again after an error (one bad packet shouldn't end it). */
  openDecoder() {
    if (!this.config) return;
    this.decoder = new AudioDecoder({ output: (data) => this.play(data), error: () => { this.errors = (this.errors || 0) + 1; this.closeDecoder(); } });
    this.decoder.configure({ codec: "opus", sampleRate: this.config.sampleRate, numberOfChannels: this.config.channels });
    this.timestamp = 0;
    this.next = 0;
  }

  packet(payload) {
    if (!this.ctx || store.sound === false) return;
    this.received = (this.received || 0) + 1;
    if (!this.decoder && this.config && (this.errors || 0) < 20) this.openDecoder();
    if (!this.decoder || this.decoder.state !== "configured") return;
    if (payload.length <= 8) return;
    // A packet that waited in the decoder would only add delay.
    if (this.decoder.decodeQueueSize > 10) return;
    try {
      this.decoder.decode(new EncodedAudioChunk({ type: "key", timestamp: this.timestamp, data: payload.subarray(8) }));
      this.timestamp += 20000;
    } catch {
      this.closeDecoder();
    }
  }

  play(data) {
    try {
      if (!this.ctx || this.ctx.state === "closed") return;
      const frames = data.numberOfFrames, channels = data.numberOfChannels;
      const now = this.ctx.currentTime;
      if (this.next < now + 0.01) this.next = now + this.startLatency;   // ran dry: save up again
      if (this.next - now > this.maxLatency) return;                    // too far behind: drop this one
      const buffer = this.ctx.createBuffer(channels, frames, data.sampleRate);
      for (let ch = 0; ch < channels; ch++) {
        const plane = new Float32Array(frames);
        data.copyTo(plane, { planeIndex: ch, format: "f32-planar" });
        buffer.copyToChannel(plane, ch);
      }
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.gain);
      source.start(this.next);
      this.next += buffer.duration;
      this.played = (this.played || 0) + 1;
    } finally {
      data.close();
    }
  }

  closeDecoder() {
    try { this.decoder?.close(); } catch { /* closed already */ }
    this.decoder = null;
  }

  stop() {
    this.closeDecoder();
    this.config = null;
    this.next = 0;
  }

  toggle() {
    store.sound = store.sound === false;
    save();
    if (store.sound) this.unlock();
    this.updateButton();
    // Tell the Mac, so it stops (or starts) sending sound.
    if (session) session.sendSettings();
  }

  updateButton() {
    const button = $("sound");
    if (!this.supported) { button.hidden = true; return; }
    button.textContent = store.sound === false ? t("Sound Off") : t("Sound On");
    button.title = store.sound === false ? t("Play your Mac’s sound here") : t("Don’t play your Mac’s sound here");
  }
}

/** What Safari on iPhone and iPad does with the page's sound (other browsers don't have this). */
function setAudioSession(type) {
  try { if (navigator.audioSession && navigator.audioSession.type !== type) navigator.audioSession.type = type; } catch { /* older Safari */ }
}

// MARK: Microphone

/**
 * This device's microphone for the Mac's apps, as "DuoBook Microphone" there (⋯ → Mac Microphone,
 * off until turned on). As in the app, it listens only while an app on the Mac uses it: the Mac
 * says when. The browser takes the Mac's own sound out of what it hears, so a call has no echo.
 * It goes as Opus packets of 20 ms, which DuoBook Host 2.1 and later play into that microphone.
 */
class Microphone {
  constructor() {
    this.supported = false;
    this.listening = false;   // an app on the Mac is using it
    this.asking = false;      // the browser's permission question is up
    this.running = null;      // { stream, context, encoder } while it's on
    const config = { codec: "opus", sampleRate: 48000, numberOfChannels: 1, bitrate: 48000 };
    if ("AudioEncoder" in window && "AudioWorkletNode" in window && navigator.mediaDevices?.getUserMedia) {
      AudioEncoder.isConfigSupported(config).then((r) => { this.supported = !!r.supported; menu.update(); }).catch(() => {});
    }
  }

  /** Turned on. Remembered in this browser, except for a Mac paired just this once: then only for the session. */
  offered(session) { return this.supported && (session.mac.once ? session.microphone === true : store.microphone === true); }

  get busy() { return this.asking || !!this.running; }

  set(on) {
    if (session?.mac.once) session.microphone = on;
    else { store.microphone = on; save(); }
    menu.update();
    session?.sendSettings();
    this.update();
  }

  /** The switch in ⋯. The browser asks for permission now, not in the middle of a call. */
  async turn(on) {
    if (!on) return this.set(false);
    const asked = session;
    try {
      const stream = await this.open();
      for (const track of stream.getTracks()) track.stop();
    } catch (error) {
      if (session === asked) this.failed(error);
      return;
    }
    if (session && session === asked) this.set(true);
  }

  async open() {
    this.asking = true;
    setAudioSession("play-and-record");
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } finally {
      this.asking = false;
      if (!this.running && !this.starting) setAudioSession("playback");
    }
  }

  failed(error) {
    this.set(false);
    session?.flash(error?.name === "NotAllowedError" ? t("This browser didn’t allow the microphone.")
      : error?.name === "NotFoundError" ? t("No microphone was found on this device.")
      : t("The microphone couldn’t start. Try turning on Mac Microphone again."));
  }

  /** From the Mac: an app there started or stopped listening. */
  wanted(now) {
    this.listening = now;
    this.update();
  }

  update() {
    const on = this.listening && !!session && this.offered(session);
    if (on && !this.running && !this.starting) this.start();
    else if (!on) this.stop();
    this.updateButton();
  }

  async start() {
    const attempt = this.starting = {};
    const made = {};
    try {
      made.stream = await this.open();
      if (this.starting !== attempt) return this.end(made);
      setAudioSession("play-and-record");
      const Context = window.AudioContext;
      try {
        made.context = new Context({ sampleRate: 48000, latencyHint: "interactive" });
        made.source = made.context.createMediaStreamSource(made.stream);
      } catch {
        // Firefox wants the microphone's own rate; the encoder takes any.
        made.context?.close();
        made.context = new Context({ latencyHint: "interactive" });
        made.source = made.context.createMediaStreamSource(made.stream);
      }
      await made.context.audioWorklet.addModule(new URL("./mic.js", import.meta.url));
      if (this.starting !== attempt) return this.end(made);
      this.encode(made);
      made.context.resume().catch(() => {});
      this.starting = null;
      this.running = made;
      // Unplugged: carry on with another one, if there is one.
      made.stream.getAudioTracks()[0].onended = () => { if (this.running === made) { this.stop(); this.update(); } };
    } catch (error) {
      this.end(made);
      if (this.starting !== attempt) return;
      this.starting = null;
      this.failed(error);
    }
    this.updateButton();
  }

  encode(made) {
    const conn = session.conn;
    const rate = made.context.sampleRate;
    made.encoder = new AudioEncoder({
      output: (chunk) => {
        // Old sound is no use: skip it while the connection is backed up.
        if (conn.backlog > 64 * 1024) return;
        const packet = new Uint8Array(chunk.byteLength);
        chunk.copyTo(packet);
        conn.send(MessageType.microphonePacket, packet);
        this.sent = (this.sent || 0) + 1;
      },
      error: (error) => { if (this.running === made) { this.stop(); this.failed(error); } },
    });
    made.encoder.configure({ codec: "opus", sampleRate: rate, numberOfChannels: 1, bitrate: 48000,
                             opus: { application: "voip", frameDuration: 20000 } });
    // Opus always plays at 48 kHz, whatever went in.
    conn.sendJSON(MessageType.microphoneConfig, { codec: "opus", sampleRate: 48000, channels: 1, framesPerPacket: 960 });
    let frames = 0;
    made.tap = new AudioWorkletNode(made.context, "microphone-tap", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
    made.tap.port.onmessage = ({ data }) => {
      if (made.encoder.state !== "configured" || made.encoder.encodeQueueSize > 20) return;
      const sound = new AudioData({ format: "f32-planar", sampleRate: rate, numberOfChannels: 1, numberOfFrames: data.length,
                                    timestamp: Math.round(frames * 1e6 / rate), data });
      frames += data.length;
      made.encoder.encode(sound);
      sound.close();
    };
    made.source.connect(made.tap);
    // Silent: it's connected so that every browser keeps it going.
    made.tap.connect(made.context.destination);
  }

  stop() {
    const was = this.running;
    this.running = this.starting = null;
    if (was) { this.end(was); setAudioSession("playback"); }
  }

  end(made) {
    for (const track of made.stream?.getTracks() || []) { track.onended = null; track.stop(); }
    try { made.encoder?.close(); } catch { /* closed already */ }
    made.context?.close().catch(() => {});
  }

  /** In the bar only while it's on, so it shows in full screen too; a click turns it off. */
  updateButton() { $("mic").hidden = !this.running; }
}

const sound = new SoundPlayer();
const microphone = new Microphone();
const menu = new MoreMenu();
const switcher = new Switcher();
/** DisplayDescriptor.allDisplays: every display in one picture. */
const ALL_DISPLAYS = 0xffffffff;
// ?debug: lets tests look at the sound player.
if (params.has("debug")) window.duobookDebug = { sound, microphone, menu, switcher, session: () => session, qrLink: () => qr?.link, onceMacs: () => onceMacs };

// MARK: Toolbar

$("pair-form").addEventListener("submit", startPairing);
$("pair-code").addEventListener("input", (e) => {
  const digits = e.target.value.replace(/\D/g, "").slice(0, 8);
  e.target.value = digits.length > 4 ? `${digits.slice(0, 4)} ${digits.slice(4)}` : digits;
});
// A new name: a new QR code with it (after a pause in typing).
let nameTimer = null;
$("browser-name").addEventListener("input", () => {
  clearTimeout(nameTimer);
  nameTimer = setTimeout(() => { store.name = browserName(); save(); startQR(); }, 600);
});
$("pair-cancel").addEventListener("click", () => home());
$("disconnect").addEventListener("click", () => home("", true));
// Closing the tab, reloading or going to another page counts as Disconnect (browsers may not
// let the last messages out; the Mac then treats it as a dropped connection).
window.addEventListener("pagehide", () => { if (session) disconnectQuietly(true); });
$("sound").addEventListener("click", () => sound.toggle());
$("mic").addEventListener("click", () => microphone.turn(false));
// Browsers start sound only after a click or a key: any of them wakes it.
// (Safari on iPhone and iPad counts only the end of a tap: touchend, pointerup, click.)
for (const event of ["pointerdown", "pointerup", "click", "keydown", "touchend"]) document.addEventListener(event, () => {
  if (!session) return;
  sound.unlock();
  if (microphone.running?.context.state === "suspended") microphone.running.context.resume().catch(() => {});
}, true);
$("show-keyboard").addEventListener("click", () => { const k = $("keyboard-input"); k.value = ""; k.focus(); });
$("full-screen").addEventListener("click", () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.().catch(() => {});
});
for (const [id, keys] of [["key-esc", ["Escape"]], ["key-tab", ["Tab"]], ["key-cmd-space", ["MetaLeft", "Space"]], ["key-cmd-tab", ["MetaLeft", "Tab"]]]) {
  $(id).addEventListener("click", () => session?.press(keys));
}

home();

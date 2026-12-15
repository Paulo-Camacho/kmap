// USB/Bluetooth transports and request/response correlation for ZMK Studio.

import { frame, Unframer } from "./framing.js";
import { encodeRequest, decodeResponse } from "./messages.js";
import { BluetoothTransport } from "./bluetooth.js";

export class StudioClient extends EventTarget {
  constructor() {
    super();
    this.port = null;
    this.bluetooth = null;
    this.transport = null;
    this.connectionEpoch = 0;
    this.writer = null;
    this.closing = null;
    this.nextRequestId = 1;
    this.pending = new Map();
    // The firmware answers one request at a time, so requests are serialised.
    this.queue = Promise.resolve();
    this.unframer = new Unframer(
      (payload) => this.handleFrame(payload),
      (msg) => this.emit("warning", msg),
    );
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  get connected() {
    return this.writer !== null;
  }

  async connectBluetooth(device = null, handoff) {
    if (this.closing) throw new Error("The previous editor connection is still closing.");
    const link = new BluetoothTransport(
      (bytes) => { if (this.bluetooth === link) this.unframer.push(bytes); },
      (error) => {
        if (this.bluetooth !== link) return;
        this.emit("error", error);
        this.disconnect(error);
      },
    );
    this.unframer.reset();
    await link.connect(device, handoff);
    this.bluetooth = link;
    this.transport = "bluetooth";
    this.connectionEpoch++;
    this.writer = { write: (bytes) => link.write(bytes) };
    link.listen();
    this.emit("connected");
  }

  async chooseSerialPort() {
    if (!("serial" in navigator)) {
      throw new Error("WebSerial unavailable. Use Chrome, Edge, or another Chromium browser over http://localhost");
    }
    return navigator.serial.requestPort();
  }

  async connect(baudRate = 115200, port) {
    if (this.closing) throw new Error("The previous editor connection is still closing.");
    port ??= await this.chooseSerialPort();
    await port.open({ baudRate });
    let reader, writer;
    try {
      if (!port.readable || !port.writable) throw new Error("The USB port is unavailable. Reconnect the keyboard.");
      reader = port.readable.getReader();
      writer = port.writable.getWriter();
    } catch (error) {
      reader?.releaseLock();
      try { await port.close(); } catch { /* already unplugged */ }
      throw error;
    }
    this.unframer.reset();
    this.transport = "usb";
    this.connectionEpoch++;
    this.port = port;
    this.writer = writer;
    this.readLoop(reader);
    this.emit("connected");
  }

  disconnect(reason = new Error("disconnected")) {
    if (this.closing) return this.closing;
    const port = this.port;
    const bluetooth = this.bluetooth;
    if (!port && !bluetooth) return;
    this.port = null;
    this.bluetooth = null;
    this.transport = null;
    this.connectionEpoch++;
    const writer = this.writer;
    const reader = this.reader;
    this.writer = null;
    for (const { reject } of this.pending.values()) reject(reason);
    this.pending.clear();
    this.queue = Promise.resolve();
    this.unframer.reset();
    this.closing = (async () => {
      if (bluetooth) await bluetooth.disconnect();
      writer?.releaseLock?.();
      try { await reader?.cancel(); } catch { /* already unplugged */ }
      try { await port?.close(); } catch { /* already unplugged */ }
    })().finally(() => {
      this.closing = null;
      this.emit("disconnected");
    });
    return this.closing;
  }

  async readLoop(reader = this.port?.readable?.getReader()) {
    const port = this.port;
    if (reader) {
      this.reader = reader;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done || this.port !== port) break;
          if (value) this.unframer.push(value);
        }
      } catch (err) {
        this.emit("error", err);
      } finally {
        reader.releaseLock();
        this.reader = null;
      }
    }
    if (this.port === port) await this.disconnect();
  }

  handleFrame(payload) {
    let msg;
    try {
      msg = decodeResponse(payload);
    } catch (err) {
      this.emit("warning", `undecodable frame: ${err.message}`);
      return;
    }
    if (!msg) return;

    if (msg.type === "notification") {
      this.emit("notification", msg.notification);
      return;
    }

    const entry = this.pending.get(msg.requestId);
    if (!entry) {
      this.emit("warning", `response for unknown request id ${msg.requestId}`);
      return;
    }
    this.pending.delete(msg.requestId);

    if (msg.subsystem === "meta" && msg.payload?.kind === "error") {
      entry.reject(new Error(`device error: ${msg.payload.name}`));
      return;
    }
    entry.resolve(msg.payload);
  }

  request(subsystem, body, timeoutMs = 5000) {
    const epoch = this.connectionEpoch;
    const run = async () => {
      if (!this.writer || epoch !== this.connectionEpoch) throw new Error("not connected to the original editor session");
      const requestId = this.nextRequestId++;
      const bytes = frame(encodeRequest(requestId, subsystem, body));

      const answer = new Promise((resolve, reject) => this.pending.set(requestId, { resolve, reject }));
      const writer = this.writer;
      let timer;
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`request ${requestId} to ${subsystem} timed out; reconnect and check the keymap`));
          // The device may still apply a request that timed out. Close the
          // session before a subsequent write can use an uncertain keymap.
          if (epoch === this.connectionEpoch) this.disconnect();
        }, timeoutMs);
      });
      try {
        const write = Promise.resolve().then(() => writer.write(bytes)).catch(error => {
          // A transport failure leaves the last edit uncertain. Preserve the
          // original error and invalidate queued writes before they can run.
          this.pending.delete(requestId);
          if (epoch === this.connectionEpoch) this.disconnect();
          throw error;
        });
        const [response] = await Promise.race([Promise.all([answer, write]), deadline]);
        return response;
      } finally {
        clearTimeout(timer);
        this.pending.delete(requestId);
      }
    };

    // Chain onto the queue, but never let one failure poison later requests.
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }
}

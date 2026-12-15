// Framed Studio bytes travel over the local server's native Bluetooth link.
// Long polling keeps response indications in order, including async lock/dirty
// notifications. Each tab owns a session; closing it releases only the editor.
export class BluetoothTransport {
  constructor(onData, onDisconnect) {
    this.onData = onData;
    this.onDisconnect = onDisconnect;
    this.session = null;
    this.cursor = 0;
    this.controller = null;
    this.releaseOnLeave = () => {
      if (this.session) navigator.sendBeacon("/api/bluetooth/disconnect",
        new Blob([JSON.stringify({ session: this.session })], { type: "application/json" }));
    };
  }

  async action(name, body, signal) {
    const timeout = AbortSignal.timeout(15000);
    const response = await fetch(`/api/bluetooth/${name}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error || "Bluetooth editor is unavailable.");
      error.handoff = result.handoff;
      throw error;
    }
    return result;
  }

  async connect(device, handoff) {
    const result = await this.action("connect", { device, handoff });
    this.session = result.session;
    this.address = result.address ?? "";
    this.controller = new AbortController();
    window.addEventListener("pagehide", this.releaseOnLeave, { once: true });
  }

  async listen() {
    const session = this.session;
    try {
      while (session === this.session) {
        const response = await fetch(`/api/bluetooth/events?session=${encodeURIComponent(session)}&after=${this.cursor}`, {
          cache: "no-store", signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(20000)]),
        });
        const result = await response.json();
        if (session !== this.session) return;
        if (!response.ok) throw new Error(result.error || "Bluetooth editor disconnected.");
        for (const event of result.events ?? []) {
          if (event.sequence <= this.cursor) continue;
          this.cursor = event.sequence;
          if (event.event === "data") this.onData(Uint8Array.from(event.data));
          else if (event.event === "disconnected") throw new Error(event.reason || "Bluetooth disconnected.");
        }
        if (result.error) throw new Error(result.error);
      }
    } catch (error) {
      if (session === this.session) this.onDisconnect(error);
    }
  }

  write(bytes) {
    return this.action("write", { session: this.session, data: Array.from(bytes) }, this.controller.signal);
  }

  async disconnect() {
    const session = this.session;
    this.session = null;
    window.removeEventListener("pagehide", this.releaseOnLeave);
    this.controller?.abort();
    if (session) {
      try { await this.action("disconnect", { session }); } catch { /* server may already be gone */ }
    }
  }
}

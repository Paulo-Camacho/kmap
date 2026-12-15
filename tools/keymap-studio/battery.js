// Battery levels for both halves, as reported by serve.py's /api/battery.
//
// The local server shares the system's existing connection through BlueZ on
// Linux or CoreBluetooth on macOS. No browser Bluetooth chooser is needed.

// The server only hands back the helper's latest report, so polling it is
// cheap; a short interval makes plugging a half into USB show up promptly.
const POLL_MS = 2000;
const POLL_EARLY_MS = 2000; // while the helper is still finding the keyboard

export const deviceKey = (device) => device?.address?.toLowerCase() || device?.name || "";

export const isStudioReady = (device) => Boolean(device?.connected && (device.studioReady ?? device.studioBle));

export function selectBluetoothDevice(devices, selectedKey, connectedAddress, previousKey = "") {
  if (connectedAddress !== undefined) {
    return devices.find((device) => deviceKey(device) === connectedAddress.toLowerCase()) ?? null;
  }
  return devices.find((device) => deviceKey(device) === selectedKey)
    ?? devices.find((device) => deviceKey(device) === previousKey && isStudioReady(device))
    ?? devices.find(isStudioReady)
    ?? devices.find((device) => device.connected)
    ?? devices[0] ?? null;
}

export class BatteryMonitor {
  // onChange({ state, name, levels: Map, reason })
  constructor(onChange) {
    this.onChange = onChange;
    this.timer = null;
    this.inflight = null;
  }

  start() {
    this.poll();
  }

  poll() {
    if (this.inflight) return this.inflight;
    this.inflight = this.read().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  async read() {
    clearTimeout(this.timer);
    let report;
    try {
      const response = await fetch("/api/battery", { cache: "no-store", signal: AbortSignal.timeout(8000) });
      report = response.ok
        ? await response.json()
        : { state: "error", reason: `server answered ${response.status}` };
    } catch {
      report = { state: "error", reason: "the kmap server is not reachable", serverUnavailable: true };
    }
    const levels = new Map(Object.entries(report.levels ?? {}));
    const state = report.state ?? "error";
    const early = (state === "starting" || state === "searching") && levels.size === 0;
    // Schedule first: a rendering error must not stop the polling and leave
    // the page frozen until it is reloaded.
    this.timer = setTimeout(() => this.poll(), early ? POLL_EARLY_MS : POLL_MS);
    try {
      this.onChange({
        state,
        name: report.name ?? "",
        address: report.address ?? "",
        split: report.split,
        studioBle: report.studioBle,
        studioReady: report.studioReady,
        levels,
        reason: report.reason ?? "",
        updatedAt: report.updatedAt ?? null,
        editorAvailable: report.bluetoothEditor === true,
        editorReason: report.bluetoothEditorReason ?? "",
        power: report.power ?? {},
        devices: Array.isArray(report.devices) ? report.devices : [],
        serverUnavailable: report.serverUnavailable === true,
      });
    } catch (err) {
      console.error("battery render failed", err);
    }
  }
}

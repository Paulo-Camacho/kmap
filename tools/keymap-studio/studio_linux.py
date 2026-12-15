#!/usr/bin/env python3
"""Persistent BlueZ Studio transport. JSON commands in, GATT indications out.

Attaches to an already-paired ZMK Studio keyboard's existing connection. Keeps
one D-Bus connection alive so StartNotify stays subscribed, and never
disconnects HID.
"""

import json
import sys
import threading

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib

SERVICE_UUID = "00000000-0196-6107-c967-c5cfb1c2482a"
RPC_UUID = "00000001-0196-6107-c967-c5cfb1c2482a"
OUTPUT_LOCK = threading.Lock()
LINK_CLOSED = "The keyboard's Bluetooth connection closed."
NOTIFY_STOPPED = "Studio notifications stopped."


def emit(report):
    with OUTPUT_LOCK:
        print(json.dumps(report), flush=True)


class Transport:
    def __init__(self, target=""):
        self.target = (target or "").strip()
        self.name = self.target
        self.address = ""
        self.bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
        self.characteristic = None
        self.device = None
        self.notifying = False
        self.lost = threading.Event()
        self.reason = None
        self.disconnect_signal = None
        self.subscription = self.bus.signal_subscribe(
            "org.bluez", "org.freedesktop.DBus.Properties", "PropertiesChanged",
            None, None, Gio.DBusSignalFlags.NONE, self.properties_changed, None,
        )

    def call(self, path, interface, method, parameters=None):
        result = self.bus.call_sync("org.bluez", path, interface, method, parameters,
                                    None, Gio.DBusCallFlags.NONE, 5000, None)
        return result.unpack()

    def _report_loss(self):
        if not self.lost.is_set():
            self.lost.set()
            emit({"event": "disconnected", "reason": self.reason})
        return False

    def disconnected(self, connection, sender, path, interface, signal, parameters, user_data):
        reason, message = parameters.unpack()
        self.reason = f"{LINK_CLOSED} {reason}: {message}"
        self._report_loss()

    def properties_changed(self, connection, sender, path, interface, signal, parameters, user_data):
        if self.lost.is_set():
            return
        changed_interface, changed, invalidated = parameters.unpack()
        previous = self.reason
        if self.notifying and path == self.characteristic and changed_interface == "org.bluez.GattCharacteristic1":
            if changed.get("Notifying") is False:
                self.reason = self.reason or NOTIFY_STOPPED
            elif "Value" in changed and not self.reason:
                emit({"event": "data", "data": list(changed["Value"])})
        if path == self.device and changed_interface == "org.bluez.Device1" and changed.get("Connected") is False:
            self.reason = LINK_CLOSED
        # BlueZ may send the property changes before Device1.Disconnected,
        # which carries the actual reason. Older versions only send properties.
        if self.reason and not previous:
            GLib.timeout_add(100, self._report_loss)

    def _find_rpc(self, objects, device_path):
        services = {path for path, item in objects.items()
                    if item.get("org.bluez.GattService1", {}).get("Device") == device_path
                    and str(item["org.bluez.GattService1"].get("UUID", "")).lower() == SERVICE_UUID}
        return next((path for path, item in objects.items()
                     if item.get("org.bluez.GattCharacteristic1", {}).get("Service") in services
                     and str(item["org.bluez.GattCharacteristic1"].get("UUID", "")).lower() == RPC_UUID), None)

    def _objects(self):
        return self.call("/", "org.freedesktop.DBus.ObjectManager", "GetManagedObjects")[0]

    def _check_device(self, objects):
        device = objects.get(self.device, {}).get("org.bluez.Device1", {})
        if not device.get("Connected") and self.reason in (None, NOTIFY_STOPPED):
            self.reason = LINK_CLOSED
        if self.reason:
            raise RuntimeError(self.reason)
        return device.get("ServicesResolved")

    def connect(self):
        objects = self._objects()
        wanted = self.target.casefold()
        for path, item in objects.items():
            device = item.get("org.bluez.Device1", {})
            if not device.get("Connected"):
                continue
            if wanted:
                identities = {
                    str(device.get("Name", "")).casefold(),
                    str(device.get("Alias", "")).casefold(),
                    str(device.get("Address", "")).casefold(),
                }
                if wanted not in identities:
                    continue
            else:
                if self._find_rpc(objects, path) is None:
                    continue
            self.device = path
            self.name = str(device.get("Name") or device.get("Alias") or self.target or "Keyboard")
            self.address = str(device.get("Address") or "")
            break
        if self.device is None:
            label = self.target or "a ZMK Studio keyboard"
            raise RuntimeError(f"Connect {label} in this laptop's Bluetooth settings first.")
        self.disconnect_signal = self.bus.signal_subscribe(
            "org.bluez", "org.bluez.Device1", "Disconnected", self.device,
            None, Gio.DBusSignalFlags.NONE, self.disconnected, None,
        )
        # Discovery in the page may predate a reconnect. Keep the original
        # device path even if a second board with the same name becomes ready.
        for delay in (0.15, 0.3, 0.6, 1.0):
            if self._check_device(objects):
                break
            self.lost.wait(delay)
            objects = self._objects()
        if not self._check_device(objects):
            raise RuntimeError(f"Bluetooth services for {self.name} are still starting. Try again shortly.")
        self.characteristic = self._find_rpc(objects, self.device)
        if self.characteristic is None:
            raise RuntimeError(
                f"Bluetooth Studio is unavailable on {self.name}. Wake the keyboard, or flash firmware with CONFIG_ZMK_STUDIO_TRANSPORT_BLE=y."
            )
        self.call(self.characteristic, "org.bluez.GattCharacteristic1", "StartNotify")
        self.notifying = True
        # Enabling indications can trigger a ZMK connection latency update.
        # Give it a few connection intervals before sending the first RPC.
        self.lost.wait(0.3)
        objects = self._objects()
        channel = objects.get(self.characteristic, {}).get("org.bluez.GattCharacteristic1", {})
        resolved = self._check_device(objects)
        self.notifying = bool(channel.get("Notifying"))
        if not resolved or not self.notifying:
            raise RuntimeError(NOTIFY_STOPPED)

    def write(self, data):
        if not isinstance(data, list) or not 0 < len(data) <= 4096 or any(type(v) is not int or not 0 <= v <= 255 for v in data):
            raise ValueError("Expected 1–4096 bytes.")
        # Twenty bytes works at the minimum ATT MTU and stays below the firmware's
        # 30-byte RX ring buffer. Acknowledged writes provide backpressure.
        for offset in range(0, len(data), 20):
            if self.reason:
                raise RuntimeError(self.reason)
            self.call(self.characteristic, "org.bluez.GattCharacteristic1", "WriteValue",
                      GLib.Variant("(aya{sv})", (bytes(data[offset:offset + 20]),
                                               {"type": GLib.Variant("s", "request")})))

    def close(self):
        self.bus.signal_unsubscribe(self.subscription)
        if self.disconnect_signal is not None:
            self.bus.signal_unsubscribe(self.disconnect_signal)
        if self.notifying and not self.reason:
            self.notifying = False
            try:
                self.call(self.characteristic, "org.bluez.GattCharacteristic1", "StopNotify")
            except GLib.Error:
                pass


def main():
    loop = GLib.MainLoop()
    transport = Transport(sys.argv[1] if len(sys.argv) > 1 else "")

    def commands():
        try:
            transport.connect()
            emit({"ready": True, "name": transport.name, "address": transport.address})
            for line in sys.stdin:
                command = json.loads(line)
                try:
                    transport.write(command.get("data"))
                    emit({"id": command["id"], "ok": True})
                except (GLib.Error, ValueError, RuntimeError) as exc:
                    emit({"id": command["id"], "error": str(exc)})
        except (GLib.Error, ValueError, RuntimeError) as exc:
            emit({"error": str(exc)})
        finally:
            transport.close()
            loop.quit()

    # Signals are delivered on the default GLib context; commands can block on
    # acknowledged writes on this worker without blocking incoming indications.
    GLib.idle_add(lambda: (threading.Thread(target=commands, daemon=True).start(), False)[1])
    loop.run()


if __name__ == "__main__":
    main()

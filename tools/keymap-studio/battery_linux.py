#!/usr/bin/env python3
"""Read already-connected ZMK keyboards through BlueZ; no pairing or scanning.

Uses systemd's busctl JSON output so the local app needs no Python packages.
Split keyboards expose an unlabelled central Battery service plus ZMK proxy
characteristics labelled "Peripheral 0", "Peripheral 1", etc. Single-battery
keyboards (such as Photon) expose one Battery service without peripheral proxies.
"""

import json
import os
import re
import subprocess
import sys
import time

POLL_S = 5
# Plugging a half into USB should show within a couple of seconds, so the
# single power characteristic is read far more often than the full scan.
POWER_POLL_S = 1
BATTERY_UUID = "0000180f-0000-1000-8000-00805f9b34fb"
LEVEL_UUID = "00002a19-0000-1000-8000-00805f9b34fb"
DESCRIPTION_UUID = "00002901-0000-1000-8000-00805f9b34fb"
POWER_UUID = "43524e01-c047-4f38-9a7e-a817fd523e10"
STUDIO_SERVICE_UUID = "00000000-0196-6107-c967-c5cfb1c2482a"
STUDIO_RPC_UUID = "00000001-0196-6107-c967-c5cfb1c2482a"
KNOWN_SPLIT_NAMES = {"eyelash corne"}
DEFAULT_NAMES = ("Eyelash Corne", "Photon")


def power_from(raw):
    if len(raw) != 3 or raw[0] != 1:
        return {}
    return {side: {"usbPowered": bool(value) if value in (0, 1) else None, "charging": None}
            for side, value in zip(("left", "right"), raw[1:])}


def unwrap(value):
    if isinstance(value, dict):
        if set(value) == {"type", "data"}:
            return unwrap(value["data"])
        return {key: unwrap(item) for key, item in value.items()}
    if isinstance(value, list):
        return [unwrap(item) for item in value]
    return value


def bluez_call(path, interface, method, *args):
    result = subprocess.run(
        ["busctl", "--system", "--json=short", "--timeout=4", "call",
         "org.bluez", path, interface, method, *args],
        capture_output=True, text=True, timeout=5, check=False,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "Bluetooth service did not answer")
    return unwrap(json.loads(result.stdout)["data"][0])


def studio_status(path, props, objects):
    uuids = {str(u).lower() for u in (props.get("UUIDs") or [])}
    services = {key for key, item in objects.items()
                if item.get("org.bluez.GattService1", {}).get("Device") == path
                and str(item["org.bluez.GattService1"].get("UUID", "")).lower() == STUDIO_SERVICE_UUID}
    ready = bool(services) and props.get("Connected") and props.get("ServicesResolved") and any(
        char.get("Service") in services and str(char.get("UUID", "")).lower() == STUDIO_RPC_UUID
        for char in (item.get("org.bluez.GattCharacteristic1", {}) for item in objects.values()))
    return bool(services or STUDIO_SERVICE_UUID in uuids), bool(ready)


class Monitor:
    def __init__(self, names="Eyelash Corne", discover_studio=None):
        if isinstance(names, str):
            self.names = [names]
            self.discover_studio = False if discover_studio is None else discover_studio
        else:
            self.names = [n for n in names if n] or list(DEFAULT_NAMES)
            self.discover_studio = True if discover_studio is None else discover_studio
        self.name = ""
        self.device = None
        self.levels = {}
        self.updated_at = None
        self.power = {}
        self.power_path = None
        self.split = False
        self.studio_ble = False
        self.studio_ready = False
        self.address = ""
        self.cache = {}

    def report(self, state, reason="", devices=None):
        return {
            "state": state,
            "name": self.name,
            "address": self.address,
            "split": self.split,
            "studioBle": self.studio_ble,
            "studioReady": self.studio_ready,
            "levels": dict(self.levels),
            "reason": reason,
            "updatedAt": self.updated_at,
            "power": dict(self.power),
            "devices": list(devices) if devices is not None else [],
        }

    def _match_rank(self, props):
        dev_names = {
            str(props.get("Name", "")).casefold(),
            str(props.get("Alias", "")).casefold(),
        }
        for index, name in enumerate(self.names):
            if name.casefold() in dev_names:
                return index
        return len(self.names)

    def _device_entry(self, path, props, advertised, ready):
        name = str(props.get("Name") or props.get("Alias") or "Keyboard")
        alias = str(props.get("Alias") or name)
        address = str(props.get("Address") or "")
        prev = self.cache.get(path, {})
        connected = bool(props.get("Connected"))
        resolved = connected and bool(props.get("ServicesResolved"))
        known_split = name.casefold() in KNOWN_SPLIT_NAMES or alias.casefold() in KNOWN_SPLIT_NAMES
        if resolved:
            studio_ble = advertised
        else:
            studio_ble = advertised or prev.get("studioBle", False)
        return {
            "path": path, "name": name, "alias": alias, "address": address,
            "connected": connected, "resolved": resolved, "knownSplit": known_split,
            "split": prev.get("split", known_split), "studioBle": studio_ble, "studioReady": ready,
            "levels": dict(prev.get("levels", {})) if resolved or not connected else {},
            "power": dict(prev.get("power", {})) if resolved or not connected else {},
            "powerPath": prev.get("powerPath") if resolved else None,
            "updatedAt": prev.get("updatedAt") if resolved or not connected else None,
            "reason": "Connected. Waiting for Bluetooth services." if connected and not resolved else "",
        }

    def _read_device(self, entry, objects):
        if not entry["resolved"]:
            return entry
        path = entry["path"]

        services = {key for key, item in objects.items()
                    if item.get("org.bluez.GattService1", {}).get("Device") == path
                    and item["org.bluez.GattService1"].get("UUID") == BATTERY_UUID}
        # BlueZ already tracks the central level on boards with Battery1.
        central = objects[path].get("org.bluez.Battery1", {}).get("Percentage")
        levels = {"left": central} if isinstance(central, int) and 0 <= central <= 100 else {}
        has_peripheral_service = False
        for char_path, item in objects.items():
            char = item.get("org.bluez.GattCharacteristic1", {})
            if char.get("Service") not in services or char.get("UUID") != LEVEL_UUID:
                continue
            descriptors = [(key, value["org.bluez.GattDescriptor1"])
                           for key, value in objects.items()
                           if value.get("org.bluez.GattDescriptor1", {}).get("Characteristic") == char_path
                           and value["org.bluez.GattDescriptor1"].get("UUID") == DESCRIPTION_UUID]
            try:
                side = "left"
                if descriptors:
                    raw = bluez_call(descriptors[0][0], "org.bluez.GattDescriptor1", "ReadValue", "a{sv}", "0")
                    label = bytes(raw).decode(errors="replace").strip("\x00")
                    match = re.fullmatch(r"Peripheral (\d+)", label)
                    if not match:
                        continue  # Never relabel an unknown peripheral as the left half.
                    has_peripheral_service = True
                    side = "right" if match[1] == "0" else f"peripheral {match[1]}"
                elif "left" in levels:
                    continue
                raw = bluez_call(char_path, "org.bluez.GattCharacteristic1", "ReadValue", "a{sv}", "0")
                if raw and 0 <= raw[0] <= 100:
                    # ZMK's proxy uses zero until the peripheral sends its first level.
                    levels[side] = None if side != "left" and raw[0] == 0 else raw[0]
            except (RuntimeError, subprocess.TimeoutExpired):
                continue

        power_path = next(
            (char_path for char_path, item in objects.items()
             if item.get("org.bluez.GattCharacteristic1", {}).get("UUID") == POWER_UUID
             and objects.get(item["org.bluez.GattCharacteristic1"].get("Service"), {})
             .get("org.bluez.GattService1", {}).get("Device") == path),
            None,
        )
        split = entry["knownSplit"] or has_peripheral_service or power_path is not None
        if not split and "left" in levels and len(levels) == 1:
            levels = {"battery": levels["left"]}

        updated_at = time.time() if any(value is not None for value in levels.values()) else None
        power = {}
        if power_path is not None:
            try:
                raw = bluez_call(power_path, "org.bluez.GattCharacteristic1", "ReadValue", "a{sv}", "0")
                power = power_from(raw)
            except (RuntimeError, subprocess.TimeoutExpired):
                power = entry["power"]

        reason = ""
        if split and "right" not in levels:
            reason = "Right battery unavailable. Check that the right half is awake and the left firmware enables battery proxying."

        return {
            **entry,
            "split": split,
            "levels": levels,
            "power": power,
            "powerPath": power_path,
            "updatedAt": updated_at,
            "reason": reason,
        }

    def _public_device(self, entry):
        return {
            "name": entry["name"],
            "alias": entry["alias"],
            "address": entry["address"],
            "connected": entry["connected"],
            "split": entry["split"],
            "studioBle": entry["studioBle"],
            "studioReady": entry["studioReady"],
            "levels": dict(entry["levels"]),
            "power": dict(entry["power"]),
            "updatedAt": entry["updatedAt"],
            "reason": entry["reason"],
        }

    def scan(self, discovered=None):
        objects = bluez_call("/", "org.freedesktop.DBus.ObjectManager", "GetManagedObjects")
        adapters = [item["org.bluez.Adapter1"] for item in objects.values()
                    if "org.bluez.Adapter1" in item]
        if not adapters or not any(item.get("Powered") for item in adapters):
            return self.report("bluetooth-off")

        matches = []
        for path, item in objects.items():
            props = item.get("org.bluez.Device1")
            if not props:
                continue
            advertised, ready = studio_status(path, props, objects)
            rank = self._match_rank(props)
            known_studio = self.cache.get(path, {}).get("studioBle", False)
            if rank < len(self.names) or (self.discover_studio and (
                known_studio or (advertised and (props.get("Connected") or props.get("Paired")))
            )):
                entry = self._device_entry(path, props, advertised, ready)
                matches.append((entry, rank))
        matches.sort(key=lambda pair: (not pair[0]["studioReady"], not pair[0]["connected"], pair[1], pair[0]["path"]))
        entries = [entry for entry, _ in matches]
        if discovered is not None:
            # Publish ready devices before any per-keyboard GATT I/O.
            discovered(self._report_entries(entries))
        entries = [self._read_device(entry, objects) for entry in entries]
        self.cache = {entry["path"]: entry for entry in entries}
        return self._report_entries(entries)

    def _report_entries(self, entries):
        public_devices = [self._public_device(entry) for entry in entries]
        connected = [entry for entry in entries if entry["connected"]]

        if not connected:
            self.power_path = None
            return self.report("away" if entries or self.device else "searching", devices=public_devices)

        selected = connected[0]
        self.device = selected["path"]
        self.name = selected["name"]
        self.address = selected["address"]
        self.split = selected["split"]
        self.studio_ble = selected["studioBle"]
        self.studio_ready = selected["studioReady"]
        self.levels = dict(selected["levels"])
        self.updated_at = selected["updatedAt"]
        self.power = dict(selected["power"])
        self.power_path = selected["powerPath"]
        return self.report("on", selected["reason"], devices=public_devices)

    def read_power(self):
        """Refresh USB power from the cached characteristic; True if it was read.

        A failed read keeps the last value: one dropped Bluetooth request should
        not flash "Power unknown". The next full scan clears it if the keyboard
        is really gone.
        """
        if self.power_path is None:
            return False
        try:
            raw = bluez_call(self.power_path, "org.bluez.GattCharacteristic1", "ReadValue", "a{sv}", "0")
        except (RuntimeError, subprocess.TimeoutExpired):
            return False
        self.power = power_from(raw)
        if self.device in self.cache:
            self.cache[self.device]["power"] = dict(self.power)
        return True


def poll(monitor, report, full_scan, discovered=None):
    """One helper tick: returns the report to print, or None if nothing changed.

    A full scan publishes discovery first and returns the sampled telemetry.
    Between scans only the power characteristic is read.
    """
    if full_scan:
        try:
            return monitor.scan(discovered)
        except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired) as exc:
            return monitor.report("error", f"Cannot read Bluetooth status: {exc}")
    if report and report["state"] == "on" and monitor.read_power():
        devices = [
            {**d, "power": dict(monitor.power)} if d.get("address") == monitor.address and d.get("name") == monitor.name else d
            for d in report.get("devices", [])
        ]
        refreshed = {**report, "power": dict(monitor.power), "devices": devices}
        if refreshed != report:
            return refreshed
    return None


def main():
    names = sys.argv[1:] if len(sys.argv) > 1 else list(DEFAULT_NAMES)
    monitor = Monitor(names)
    parent = os.getppid()
    next_scan = 0.0
    report = None

    def publish(latest):
        nonlocal report
        if latest is not None and latest != report:
            report = latest
            print(json.dumps(report), flush=True)

    while os.getppid() == parent:
        now = time.monotonic()
        full_scan = now >= next_scan
        if full_scan:
            next_scan = now + POLL_S
        publish(poll(monitor, report, full_scan, discovered=publish))
        time.sleep(POWER_POLL_S)


if __name__ == "__main__":
    main()

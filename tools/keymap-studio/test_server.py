"""Local request handling, optional firmware actions, and keyboard discovery."""

import importlib.util
import io
import json
import tempfile
import unittest
from email.message import Message
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location("corne_studio_server", Path(__file__).with_name("serve.py"))
serve = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(serve)

BATTERY_SPEC = importlib.util.spec_from_file_location("corne_battery_mac", Path(__file__).with_name("battery_mac.py"))
battery_mac = importlib.util.module_from_spec(BATTERY_SPEC)
BATTERY_SPEC.loader.exec_module(battery_mac)

LINUX_SPEC = importlib.util.spec_from_file_location("corne_battery_linux", Path(__file__).with_name("battery_linux.py"))
battery_linux = importlib.util.module_from_spec(LINUX_SPEC)
LINUX_SPEC.loader.exec_module(battery_linux)


def handler(payload=None, path="/"):
    instance = object.__new__(serve.StudioHandler)
    instance.server = SimpleNamespace(corne_tools=False, server_port=8182)
    instance.headers = Message()
    instance.headers["Content-Type"] = "application/json"
    instance.headers["Origin"] = "http://localhost:8182"
    instance.path = path
    raw = json.dumps(payload).encode()
    instance.headers["Content-Length"] = str(len(raw))
    instance.rfile = io.BytesIO(raw)
    replies = []
    instance._json = lambda status, body: replies.append((status, body))
    return instance, replies


class LocalRequestTests(unittest.TestCase):
    def test_malformed_requests_do_not_start_operations(self):
        for route in ["/api/commit-push", "/api/flash", "/api/bluetooth/connect", "/api/keymap"]:
            for body, length in [(b"{", "1"), (b"[]", "2"), (b"{}", "3"), (b"", "bad"), (b"", "9999999")]:
                with self.subTest(route=route, length=length):
                    instance, replies = handler(path=route)
                    instance.server.corne_tools = True
                    instance.headers.replace_header("Content-Length", length)
                    instance.rfile = io.BytesIO(body)
                    with patch.object(serve, "run") as run, patch.object(serve.BLUETOOTH, "connect") as connect:
                        (instance.do_PUT if route == "/api/keymap" else instance.do_POST)()
                        run.assert_not_called()
                        connect.assert_not_called()
                    self.assertEqual(replies[0][0], 400)

    def test_failed_replacement_keeps_original_file_and_cleans_up(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "test.keymap"
            target.write_text("previous")
            instance, replies = handler({"text": 'compatible = "zmk,keymap";'}, "/api/keymap")
            instance.server.corne_tools = True
            with patch.object(serve, "KEYMAP", target), patch.object(Path, "replace", side_effect=OSError(5, "I/O error")):
                instance.do_PUT()
            self.assertEqual(replies[0][0], 500)
            self.assertEqual(target.read_text(), "previous")
            self.assertEqual(list(Path(directory).iterdir()), [target])

    def test_project_actions_require_valid_fields(self):
        flash = {"runId": 123, "sha": "a" * 40}
        for payload in [flash, dict(flash, half=3), dict(flash, half="right", kind=[]),
                        dict(flash, half="left", runId=True), {"message": 3}]:
            route = "/api/commit-push" if "message" in payload else "/api/flash"
            instance, replies = handler(payload, route)
            instance.server.corne_tools = True
            with patch.object(serve, "run") as run:
                instance.do_POST()
                run.assert_not_called()
            self.assertEqual(replies[0][0], 400)

    def test_keymap_write_preserves_permissions_and_counts_utf8_bytes(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "test.keymap"
            target.write_text("previous")
            target.chmod(0o640)
            text = 'compatible = "zmk,keymap"; // café'
            instance, replies = handler({"text": text}, "/api/keymap")
            instance.server.corne_tools = True
            with patch.object(serve, "KEYMAP", target):
                instance.do_PUT()
            self.assertEqual(replies, [(200, {"path": str(target), "bytes": len(text.encode())})])
            self.assertEqual(target.read_text(), text)
            self.assertEqual(target.stat().st_mode & 0o777, 0o640)
            self.assertEqual(list(Path(directory).iterdir()), [target])


class PipelineTests(unittest.TestCase):
    def test_generic_mode_does_not_expose_checkout_routes(self):
        for method, route in [
            ("GET", "/api/keymap"), ("GET", "/api/repo"), ("GET", "/api/run?sha=abc"),
            ("PUT", "/api/keymap"), ("POST", "/api/commit-push"), ("POST", "/api/flash"),
        ]:
            with self.subTest(method=method, route=route):
                instance, replies = handler(path=route)
                with patch.object(serve, "run") as run:
                    getattr(instance, "do_" + method)()
                run.assert_not_called()
                self.assertEqual(replies[0][0], 404)

    def test_corne_mode_is_reported_and_exposes_explicit_project_routes(self):
        instance, replies = handler(path="/api/config")
        instance.do_GET()
        instance.server.corne_tools = True
        instance.do_GET()
        self.assertEqual(replies, [(200, {"corneTools": False}), (200, {"corneTools": True})])
        instance.path = "/api/repo"
        with patch.object(instance, "api_repo_status") as repo:
            instance.do_GET()
        repo.assert_called_once()

    def test_bootloader_requires_nicenano_and_uf2_info(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "RPI-RP2").mkdir()
            (root / "NICENANO").mkdir()
            with patch.object(serve, "mount_roots", return_value=[root]):
                self.assertIsNone(serve.bootloader_volume())
                (root / "NICENANO" / "INFO_UF2.TXT").write_text("UF2 Bootloader\n")
                self.assertEqual(serve.bootloader_volume(), root / "NICENANO")
                second = root / "NICENANO1"
                second.mkdir()
                (second / "INFO_UF2.TXT").write_text("UF2 Bootloader\n")
                self.assertIsNone(serve.bootloader_volume())

    def test_build_lookup_filters_to_selected_commit(self):
        sha = "a" * 40
        other = "b" * 40
        runs = [
            {"headSha": other, "workflowName": serve.WORKFLOW_NAME, "databaseId": 1,
             "status": "completed", "conclusion": "success", "url": "wrong"},
            {"headSha": sha, "workflowName": serve.WORKFLOW_NAME, "databaseId": 2,
             "status": "completed", "conclusion": "success", "url": "right"},
        ]
        instance, replies = handler(path=f"/api/run?sha={sha}")
        with patch.object(serve, "run", return_value=(True, json.dumps(runs), "")) as run:
            instance.api_run_status()
        self.assertEqual(replies[0][1]["runId"], 2)
        self.assertIn(sha, run.call_args.args[0])

    def test_flash_rejects_another_build_before_copy(self):
        sha = "a" * 40
        instance, replies = handler({"runId": 123, "sha": sha, "half": "left"})
        wrong_build = {"headSha": "b" * 40, "workflowName": serve.WORKFLOW_NAME,
                       "status": "completed", "conclusion": "success"}
        with patch.object(serve, "run", return_value=(True, json.dumps(wrong_build), "")) as run:
            instance.api_flash(instance._body())
        self.assertEqual(replies[0][0], 409)
        self.assertEqual(run.call_count, 1)

    def _flash_with_copy_error(self, rebooted):
        sha = "a" * 40
        instance, replies = handler({"runId": 123, "sha": sha, "half": "left"})
        build = {"headSha": sha, "workflowName": serve.WORKFLOW_NAME,
                 "status": "completed", "conclusion": "success"}

        def fake_run(args, timeout=120):
            if args[:3] == ["gh", "run", "download"]:
                Path(args[args.index("-D") + 1], serve.FIRMWARE_LEFT).write_bytes(b"uf2")
                return True, "", ""
            return True, json.dumps(build), ""

        with tempfile.TemporaryDirectory() as drive, \
                patch.object(serve, "run", side_effect=fake_run), \
                patch.object(serve, "bootloader_volume", return_value=Path(drive)), \
                patch.object(serve, "write_uf2", side_effect=OSError(5, "Input/output error")), \
                patch.object(serve, "rebooted_after_copy", return_value=rebooted):
            instance.api_flash(instance._body())
        return replies[0]

    def test_flash_io_error_then_reboot_counts_as_flashed(self):
        status, body = self._flash_with_copy_error(rebooted=True)
        self.assertEqual(status, 200)
        self.assertEqual(body["flashed"], serve.FIRMWARE_LEFT)
        self.assertIn("rebooted", body["note"])

    def test_flash_io_error_with_drive_still_mounted_fails(self):
        status, body = self._flash_with_copy_error(rebooted=False)
        self.assertEqual(status, 500)
        self.assertIn("still mounted", body["hint"])

    def test_rebooted_after_copy_waits_for_drive_to_vanish(self):
        seen = iter([True, True, False])
        with patch.object(serve, "volume_present", side_effect=lambda v: next(seen)), \
                patch.object(serve.time, "sleep"):
            self.assertTrue(serve.rebooted_after_copy(Path("/x"), wait=10))
        with patch.object(serve, "volume_present", return_value=True), \
                patch.object(serve.time, "sleep"):
            self.assertFalse(serve.rebooted_after_copy(Path("/x"), wait=0))

    def test_unpushed_count_without_upstream_checks_all_origin_branches(self):
        calls = []

        def fake_run(args, timeout=120):
            calls.append(args)
            if "rev-parse" in args:
                return False, "", ""  # origin/<branch> does not exist
            return True, "2", ""

        with patch.object(serve, "run", side_effect=fake_run):
            self.assertEqual(serve.unpushed_count("fresh"), 2)
        self.assertIn("--remotes=origin", calls[-1])

    def test_push_only_when_nothing_to_commit_but_commits_are_local(self):
        ran = []

        def fake_run(args, timeout=120):
            ran.append(args[:2])
            if args[:3] == ["git", "rev-parse", "--abbrev-ref"]:
                return True, "studio", ""
            if args[:2] == ["git", "diff"]:
                return True, "", ""  # nothing staged
            if args[:2] == ["git", "rev-parse"]:
                return True, "c" * 40, ""
            return True, "", ""

        instance, replies = handler({"message": "x"})
        with patch.object(serve, "run", side_effect=fake_run), \
                patch.object(serve, "unpushed_count", return_value=1):
            instance.api_commit_push(instance._body())
        self.assertEqual(replies[0][0], 200)
        self.assertIn(["git", "push"], ran)
        self.assertNotIn(["git", "commit"], ran)

        instance, replies = handler({"message": "x"})
        with patch.object(serve, "run", side_effect=fake_run), \
                patch.object(serve, "unpushed_count", return_value=0):
            instance.api_commit_push(instance._body())
        self.assertEqual(replies[0][0], 400)



class BatteryTests(unittest.TestCase):
    def test_level_characteristics_map_to_halves(self):
        self.assertEqual(battery_mac.side_for(""), "left")
        self.assertEqual(battery_mac.side_for(None), "left")
        self.assertEqual(battery_mac.side_for("Peripheral 0"), "right")
        self.assertEqual(battery_mac.side_for("Peripheral 1"), "peripheral 1")

    def test_zero_level_means_no_reading_yet(self):
        self.assertIsNone(battery_mac.level_from(b"\x00"))
        self.assertIsNone(battery_mac.level_from(b""))
        self.assertIsNone(battery_mac.level_from(b"\xff"))
        self.assertEqual(battery_mac.level_from(b"\x57"), 87)
        self.assertEqual(battery_mac.level_from(b"\x00", peripheral=False), 0)

    def test_linux_does_not_require_the_macos_venv(self):
        with patch.object(serve.sys, "platform", "linux"), \
                patch.object(serve.shutil, "which", return_value="/usr/bin/busctl"):
            self.assertIsNone(serve.BatteryBridge.unavailable_reason())

    def test_bridge_reports_unavailable_without_helper_venv(self):
        bridge = serve.BatteryBridge()
        with patch.object(serve, "BATTERY_PYTHON", Path("/nonexistent/python")), \
                patch.object(serve.sys, "platform", "darwin"):
            status = bridge.status()
        self.assertEqual(status["state"], "unavailable")
        self.assertIsNone(bridge.proc)

    def test_battery_route_returns_bridge_status(self):
        instance, replies = handler(path="/api/battery")
        with (patch.object(serve.BATTERY, "status", return_value={"state": "on", "levels": {"left": 80}}),
              patch.object(serve, "bluetooth_editor_status", return_value={"bluetoothEditor": True})):
            instance.do_GET()
        self.assertEqual(replies, [(200, {"state": "on", "levels": {"left": 80},
                                         "bluetoothEditor": True})])

    def test_missing_gio_reports_usb_fallback_without_hiding_battery(self):
        instance, replies = handler(path="/api/battery")
        serve.bluetooth_editor_status.cache_clear()
        self.addCleanup(serve.bluetooth_editor_status.cache_clear)
        with (patch.object(serve.sys, "platform", "linux"),
              patch.object(serve, "run", return_value=(False, "", "No module named gi")) as run,
              patch.object(serve.BATTERY, "status", return_value={"state": "on", "levels": {"left": 80}})):
            instance.do_GET()
            instance.do_GET()
        run.assert_called_once()
        self.assertEqual(replies[0], replies[1])
        status, report = replies[0]
        self.assertEqual(status, 200)
        self.assertEqual(report["levels"], {"left": 80})
        self.assertFalse(report["bluetoothEditor"])
        self.assertIn("python3-gi", report["bluetoothEditorReason"])


class LinuxBatteryTests(unittest.TestCase):
    def setUp(self):
        self.device = "/org/bluez/hci0/dev_keyboard"
        self.left = self.device + "/service0010/char0011"
        self.right = self.device + "/service0015/char0016"
        self.desc = self.right + "/desc001a"
        self.objects = {
            "/org/bluez/hci0": {"org.bluez.Adapter1": {"Powered": True}},
            self.device: {"org.bluez.Device1": {"Name": "Eyelash Corne", "Alias": "My keyboard",
                                                "Connected": True, "ServicesResolved": True}},
            self.device + "/service0010": {"org.bluez.GattService1": {
                "Device": self.device, "UUID": battery_linux.BATTERY_UUID}},
            self.device + "/service0015": {"org.bluez.GattService1": {
                "Device": self.device, "UUID": battery_linux.BATTERY_UUID}},
            self.left: {"org.bluez.GattCharacteristic1": {
                "Service": self.device + "/service0010", "UUID": battery_linux.LEVEL_UUID}},
            self.right: {"org.bluez.GattCharacteristic1": {
                "Service": self.device + "/service0015", "UUID": battery_linux.LEVEL_UUID}},
            self.desc: {"org.bluez.GattDescriptor1": {
                "Characteristic": self.right, "UUID": battery_linux.DESCRIPTION_UUID}},
        }
        self.values = {self.left: [23], self.right: [62], self.desc: list(b"Peripheral 0")}
        self.monitor = battery_linux.Monitor("Eyelash Corne")

    def call(self, path, interface, method, *args):
        if method == "GetManagedObjects":
            return self.objects
        return self.values[path]

    def scan(self):
        with patch.object(battery_linux, "bluez_call", side_effect=self.call):
            return self.monitor.scan()

    def test_both_halves_map_by_description_and_ignore_unrelated_devices(self):
        self.objects["/other/char"] = {"org.bluez.GattCharacteristic1": {
            "Service": "/other/service", "UUID": battery_linux.LEVEL_UUID}}
        report = self.scan()
        self.assertEqual(report["state"], "on")
        self.assertEqual(report["levels"], {"left": 23, "right": 62})
        self.assertIsNotNone(report["updatedAt"])

    def test_connection_is_visible_before_batteries_are_available(self):
        self.objects[self.device]["org.bluez.Device1"]["ServicesResolved"] = False
        report = self.scan()
        self.assertEqual(report["state"], "on")
        self.assertEqual(report["levels"], {})

    def test_proxy_zero_is_unknown_but_central_zero_is_real(self):
        self.values[self.left] = self.values[self.right] = [0]
        self.assertEqual(self.scan()["levels"], {"left": 0, "right": None})

    def test_unknown_proxy_description_never_overwrites_left(self):
        self.values[self.desc] = list(b"Unknown peripheral")
        self.assertEqual(self.scan()["levels"], {"left": 23})

    def test_unreadable_battery_still_reports_connected_and_uses_central_fallback(self):
        self.objects[self.device]["org.bluez.Battery1"] = {"Percentage": 23}
        original = self.call

        def fail_reads(path, interface, method, *args):
            if method == "ReadValue":
                raise RuntimeError("Not permitted")
            return original(path, interface, method, *args)

        with patch.object(battery_linux, "bluez_call", side_effect=fail_reads):
            report = self.monitor.scan()
        self.assertEqual(report["state"], "on")
        self.assertEqual(report["levels"], {"left": 23})

    def test_disconnect_and_bluetooth_off_keep_last_known_levels(self):
        self.scan()
        self.objects[self.device]["org.bluez.Device1"]["Connected"] = False
        report = self.scan()
        self.assertEqual(report["state"], "away")
        self.assertEqual(report["levels"], {"left": 23, "right": 62})
        self.objects["/org/bluez/hci0"]["org.bluez.Adapter1"]["Powered"] = False
        self.assertEqual(self.scan()["state"], "bluetooth-off")

    def test_busctl_json_variants_are_unwrapped(self):
        wrapped = {"org.bluez.Device1": {"Connected": {"type": "b", "data": True},
                                         "UUIDs": {"type": "as", "data": ["battery"]}}}
        self.assertEqual(battery_linux.unwrap(wrapped), {
            "org.bluez.Device1": {"Connected": True, "UUIDs": ["battery"]}})

    def test_power_telemetry_requires_known_version_and_preserves_unknown(self):
        self.assertEqual(battery_linux.power_from([1, 1, 0]), {
            "left": {"usbPowered": True, "charging": None},
            "right": {"usbPowered": False, "charging": None}})
        self.assertIsNone(battery_linux.power_from([1, 0, 255])["right"]["usbPowered"])
        self.assertEqual(battery_linux.power_from([2, 1, 1]), {})
        self.assertEqual(battery_linux.power_from([]), {})

    def test_power_characteristic_is_read_from_the_selected_keyboard(self):
        power = self.device + "/service_power/char_power"
        self.objects[self.device + "/service_power"] = {"org.bluez.GattService1": {"Device": self.device}}
        self.objects[power] = {"org.bluez.GattCharacteristic1": {
            "Service": self.device + "/service_power", "UUID": battery_linux.POWER_UUID}}
        self.values[power] = [1, 0, 1]
        self.assertEqual(self.scan()["power"]["right"], {"usbPowered": True, "charging": None})


    def _with_power(self, value):
        power = self.device + "/service_power/char_power"
        self.objects[self.device + "/service_power"] = {"org.bluez.GattService1": {"Device": self.device}}
        self.objects[power] = {"org.bluez.GattCharacteristic1": {
            "Service": self.device + "/service_power", "UUID": battery_linux.POWER_UUID}}
        self.values[power] = value
        return power

    def test_plugging_in_a_half_shows_between_full_scans(self):
        power = self._with_power([1, 0, 0])
        with patch.object(battery_linux, "bluez_call", side_effect=self.call):
            report = battery_linux.poll(self.monitor, None, full_scan=True)
            self.assertFalse(report["power"]["right"]["usbPowered"])
            self.assertIsNone(battery_linux.poll(self.monitor, report, full_scan=False))
            self.values[power] = [1, 0, 1]  # right half plugged into USB
            refreshed = battery_linux.poll(self.monitor, report, full_scan=False)
        self.assertTrue(refreshed["power"]["right"]["usbPowered"])
        self.assertEqual(refreshed["levels"], report["levels"])

    def test_failed_power_read_keeps_last_known_state(self):
        self._with_power([1, 1, 1])
        report = self.scan()

        def fail(path, interface, method, *args):
            raise RuntimeError("In Progress")

        with patch.object(battery_linux, "bluez_call", side_effect=fail):
            self.assertIsNone(battery_linux.poll(self.monitor, report, full_scan=False))
        self.assertTrue(self.monitor.power["left"]["usbPowered"])

    def test_firmware_without_power_reporting_clears_power(self):
        self.assertEqual(self.scan()["power"], {})
        self.assertFalse(self.monitor.read_power())

    def test_photon_single_battery_device_has_no_split_warning(self):
        photon = "/org/bluez/hci0/dev_C8_1B_8C_C0_D9_C6"
        photon_bat = photon + "/service0010/char0011"
        self.objects[self.device]["org.bluez.Device1"]["Connected"] = False
        self.objects[photon] = {
            "org.bluez.Device1": {
                "Name": "Photon",
                "Alias": "Photon",
                "Address": "C8:1B:8C:C0:D9:C6",
                "Connected": True,
                "ServicesResolved": True,
                "UUIDs": [battery_linux.STUDIO_SERVICE_UUID, battery_linux.BATTERY_UUID],
            }
        }
        self.objects[photon + "/service0010"] = {
            "org.bluez.GattService1": {"Device": photon, "UUID": battery_linux.BATTERY_UUID}
        }
        self.objects[photon_bat] = {
            "org.bluez.GattCharacteristic1": {"Service": photon + "/service0010", "UUID": battery_linux.LEVEL_UUID}
        }
        self.values[photon_bat] = [55]
        monitor = battery_linux.Monitor(["Eyelash Corne", "Photon"])
        with patch.object(battery_linux, "bluez_call", side_effect=self.call):
            report = monitor.scan()
        self.assertEqual(report["state"], "on")
        self.assertEqual(report["name"], "Photon")
        self.assertEqual(report["address"], "C8:1B:8C:C0:D9:C6")
        self.assertFalse(report["split"])
        self.assertTrue(report["studioBle"])
        self.assertEqual(report["levels"], {"battery": 55})
        self.assertEqual(report["reason"], "")
        self.assertEqual([d["name"] for d in report["devices"]], ["Photon", "Eyelash Corne"])
        self.assertTrue(report["devices"][0]["connected"])
        self.assertFalse(report["devices"][1]["connected"])

    def test_discovers_any_connected_zmk_studio_keyboard(self):
        custom = "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF"
        self.objects[custom] = {
            "org.bluez.Device1": {
                "Name": "Custom Board",
                "Alias": "Custom Board",
                "Address": "AA:BB:CC:DD:EE:FF",
                "Connected": True,
                "ServicesResolved": True,
                "UUIDs": [battery_linux.STUDIO_SERVICE_UUID],
            },
            "org.bluez.Battery1": {"Percentage": 82},
        }
        service = custom + "/studio"
        char = service + "/rpc"
        self.objects[service] = {"org.bluez.GattService1": {"Device": custom, "UUID": battery_linux.STUDIO_SERVICE_UUID}}
        self.objects[char] = {"org.bluez.GattCharacteristic1": {"Service": service, "UUID": battery_linux.STUDIO_RPC_UUID}}
        monitor = battery_linux.Monitor(["Eyelash Corne", "Photon"])
        published = []
        with patch.object(battery_linux, "bluez_call", side_effect=self.call) as call:
            def discovered(report):
                self.assertEqual([item.args[2] for item in call.call_args_list], ["GetManagedObjects"])
                published.append(report)

            report = monitor.scan(discovered)
        self.assertEqual(published[0]["devices"][0]["name"], "Custom Board")
        self.assertTrue(published[0]["devices"][0]["studioReady"])
        self.assertEqual(report["state"], "on")
        self.assertEqual(report["name"], "Custom Board")
        self.assertFalse(report["split"])
        self.assertTrue(report["studioBle"])
        self.assertEqual(report["levels"], {"battery": 82})
        self.assertTrue(report["studioReady"])

        props = self.objects[custom]["org.bluez.Device1"]
        props.update(Connected=False, ServicesResolved=False, UUIDs=[])
        del self.objects[service], self.objects[char]
        with patch.object(battery_linux, "bluez_call", side_effect=self.call):
            report = monitor.scan()
        offline = next(entry for entry in report["devices"] if entry["name"] == "Custom Board")
        self.assertFalse(offline["connected"])
        self.assertFalse(offline["studioReady"])
        self.assertEqual(offline["levels"], {"battery": 82})


if __name__ == "__main__":
    unittest.main()

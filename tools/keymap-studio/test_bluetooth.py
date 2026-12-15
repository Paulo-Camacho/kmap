"""Session isolation and byte-stream delivery; no keyboard required."""
import unittest
import time
from email.message import Message
from types import SimpleNamespace
from unittest.mock import Mock, patch

from bluetooth_bridge import BluetoothBridge
import serve


class BluetoothBridgeTests(unittest.TestCase):
    def bridge(self):
        bridge = BluetoothBridge()
        bridge.session = "owned-session"
        bridge.proc = Mock()
        bridge.proc.poll.return_value = None
        return bridge

    def test_wrong_tab_cannot_write_or_disconnect(self):
        bridge = self.bridge()
        for action in (lambda: bridge.write("other-tab", [1]), lambda: bridge.disconnect("other-tab")):
            with self.assertRaisesRegex(RuntimeError, "expired"):
                action()
        bridge.proc.stdin.write.assert_not_called()
        bridge.proc.stdin.close.assert_not_called()

    def test_oversize_or_non_bytes_never_reach_hardware(self):
        bridge = self.bridge()
        for data in ([], [256], [-1], [True], ["1"], [0] * 4097):
            with self.assertRaises(ValueError):
                bridge.write("owned-session", data)
        bridge.proc.stdin.write.assert_not_called()

    def test_write_waits_for_native_ack_and_propagates_error(self):
        bridge = self.bridge()
        bridge.proc.stdin.flush.side_effect = lambda: bridge.answers.update({bridge.next_id: {"ok": True}})
        self.assertEqual(bridge.write("owned-session", [0xab, 1, 0xad]), {"ok": True})
        bridge.proc.stdin.flush.side_effect = lambda: bridge.answers.update({bridge.next_id: {"error": "Not connected"}})
        with self.assertRaisesRegex(RuntimeError, "Not connected"):
            bridge.write("owned-session", [1])

    def test_poll_delivers_ordered_events_after_cursor(self):
        bridge = self.bridge()
        bridge.events.extend([{"sequence": 1, "data": [10]}, {"sequence": 2, "data": [20]}])
        bridge.sequence = 2
        self.assertEqual(bridge.poll("owned-session", 1)["events"], [{"sequence": 2, "data": [20]}])

    def test_dropped_data_requires_reconnect_instead_of_partial_response(self):
        bridge = self.bridge()
        bridge.events.append({"sequence": 5, "data": [20]})
        bridge.sequence = 5
        with self.assertRaisesRegex(RuntimeError, "missed"):
            bridge.poll("owned-session", 0)

    def test_second_tab_cannot_replace_a_live_session(self):
        bridge = self.bridge()
        bridge.last_access = time.monotonic()
        with patch("bluetooth_bridge.sys.platform", "linux"):
            with self.assertRaisesRegex(RuntimeError, "another tab"):
                bridge.connect()
        self.assertEqual(bridge.session, "owned-session")

    def test_handoff_requires_current_offer_and_revokes_previous_owner(self):
        bridge = self.bridge()
        bridge.last_access = time.monotonic()
        with self.assertRaisesRegex(RuntimeError, "another tab"):
            bridge.connect("Photon", "outdated-offer")
        with patch("bluetooth_bridge.subprocess.Popen", side_effect=OSError("device unavailable")):
            with self.assertRaisesRegex(OSError, "device unavailable"):
                bridge.connect("Photon", bridge.handoff)
        with self.assertRaisesRegex(RuntimeError, "expired"):
            bridge.disconnect("owned-session")

    def test_connect_rejects_invalid_device_identifier(self):
        bridge = BluetoothBridge()
        with patch("bluetooth_bridge.sys.platform", "linux"):
            for bad in (123, ["Photon"], "x" * 129):
                with self.assertRaises(ValueError):
                    bridge.connect(bad)


class BluetoothRouteTests(unittest.TestCase):
    def handler(self, origin, body=None):
        handler = object.__new__(serve.StudioHandler)
        handler.path = "/api/bluetooth/connect"
        handler.server = SimpleNamespace(server_port=8183)
        handler.headers = Message()
        handler.headers["Content-Type"] = "application/json"
        handler.headers["Origin"] = origin
        handler._body = lambda: body if body is not None else {}
        handler._json = Mock()
        return handler

    def test_other_websites_cannot_open_keyboard_editor(self):
        handler = self.handler("https://unrelated.example")
        with patch.object(serve.BLUETOOTH, "connect") as connect:
            handler.do_POST()
        connect.assert_not_called()
        self.assertEqual(handler._json.call_args.args[0], 403)

    def test_local_page_receives_its_own_session(self):
        handler = self.handler("http://localhost:8183")
        with patch.object(serve.BLUETOOTH, "connect", return_value={"session": "test-session"}):
            handler.do_POST()
        handler._json.assert_called_once_with(200, {"session": "test-session"})

    def test_connect_forwards_requested_keyboard(self):
        handler = self.handler("http://localhost:8183", {"device": "Photon"})
        with patch.object(serve.BLUETOOTH, "connect", return_value={"session": "s2", "name": "Photon"}) as connect:
            handler.do_POST()
        connect.assert_called_once_with("Photon", None)
        handler._json.assert_called_once_with(200, {"session": "s2", "name": "Photon"})


if __name__ == "__main__":
    unittest.main()

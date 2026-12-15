#!/usr/bin/env python3
"""Static server for the studio UI, plus a tiny keymap-file API.

WebSerial needs a secure context, and file:// does not qualify, so the page is
served over http://localhost. Caching is disabled: the ES modules are edited in
place and a stale module is indistinguishable from a bug in the firmware.

The loopback API exposes Bluetooth Studio and battery status. The optional
Corne tools also expose this checkout's combo source and firmware workflow.
"""

import argparse
import collections
import errno
import getpass
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import webbrowser
from functools import lru_cache, partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from bluetooth_bridge import BluetoothBridge, EditorBusy

HERE = Path(__file__).resolve().parent
REPO = (HERE / ".." / "..").resolve()
KEYMAP = (REPO / "config" / "eyelash_corne.keymap").resolve()
MAX_WRITE_BYTES = 512 * 1024

# Firmware artifact names from build.yaml (exact filenames in the CI zip).
FIRMWARE_LEFT = "eyelash_corne_studio_left.uf2"
FIRMWARE_RIGHT = "eyelash_corne_right nice_view-nice_nano_v2-zmk.uf2"
FIRMWARE_SETTINGS_RESET = "settings_reset-nice_nano_v2-zmk.uf2"
WORKFLOW_NAME = "Build ZMK firmware (vendored)"
# nice_nano_v2 in bootloader mode mounts as a mass-storage volume.
BOOTLOADER_HINTS = ("NICENANO", "NICE_NANO")
CORNE_ROUTES = {"/api/keymap", "/api/repo", "/api/run", "/api/commit-push", "/api/flash"}


def run(args, timeout=120):
    """Run a command in the repo and return (ok, stdout, stderr)."""
    try:
        done = subprocess.run(
            args, cwd=REPO, capture_output=True, text=True, timeout=timeout, check=False,
        )
    except FileNotFoundError:
        return False, "", f"{args[0]} not installed"
    except subprocess.TimeoutExpired:
        return False, "", f"{args[0]} timed out"
    return done.returncode == 0, done.stdout.strip(), done.stderr.strip()


@lru_cache(maxsize=1)
def bluetooth_editor_status():
    if not sys.platform.startswith("linux"):
        return {"bluetoothEditor": False}
    # Check once with the same interpreter and isolation as the Bluetooth helper.
    ok, _, _ = run(
        [sys.executable, "-I", "-c", "import gi; gi.require_version('Gio', '2.0'); from gi.repository import Gio"],
        timeout=3,
    )
    if ok:
        return {"bluetoothEditor": True}
    return {
        "bluetoothEditor": False,
        "bluetoothEditorReason": "For Bluetooth, install Python GObject (python-gobject on Arch, python3-gi on Debian/Ubuntu), then restart kmap. USB also works without it.",
    }


def mount_roots():
    """Directories whose children are removable-drive mount points.

    macOS mounts under /Volumes; Linux automounters (udisks2, udiskie, GNOME)
    use /run/media/$USER or /media/$USER, and some distros plain /media.
    """
    user = getpass.getuser()
    return [
        Path("/Volumes"),
        Path("/run/media") / user,
        Path("/media") / user,
        Path("/media"),
    ]


def bootloader_volume():
    """Return a bootloader volume only if exactly one candidate is mounted."""
    candidates = set()
    for root in mount_roots():
        if not root.is_dir():
            continue
        try:
            entries = list(root.iterdir())
        except OSError:
            continue
        for entry in entries:
            name = entry.name.upper().replace(" ", "")
            # Automounters can append a number when two drives share a label.
            if name.rstrip("0123456789_") in BOOTLOADER_HINTS and entry.is_dir() and (entry / "INFO_UF2.TXT").is_file():
                candidates.add(entry.resolve())
    return candidates.pop() if len(candidates) == 1 else None


def write_uf2(source, dest):
    """Copy a UF2 and force it to the device before returning.

    Linux buffers writes to removable drives, so without the fsync the request
    can report success while the firmware still sits in the page cache. Only
    the data is copied: FAT has no permission bits for copy2 to set.
    """
    with open(source, "rb") as src, open(dest, "wb") as out:
        shutil.copyfileobj(src, out)
        out.flush()
        os.fsync(out.fileno())


def volume_present(volume):
    """Whether the bootloader drive is still mounted and readable."""
    try:
        return os.path.ismount(volume) and (volume / "INFO_UF2.TXT").is_file()
    except OSError:
        return False


def rebooted_after_copy(volume, wait=6.0, step=0.25):
    """Whether the bootloader drive went away shortly after a failed copy.

    The nice!nano bootloader reboots into the new firmware as soon as it has
    every UF2 block, often while the host is still writing FAT metadata or
    syncing, so the copy ends in EIO even though the flash worked. A bootloader
    that did not get the whole file stays mounted, waiting for the rest.
    """
    deadline = time.monotonic() + wait
    while True:
        if not volume_present(volume):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(step)


def unpushed_count(branch):
    """Commits on HEAD that GitHub has not seen, so no CI build can exist.

    A branch that was never pushed has no origin/<branch> to compare with;
    asking git about it fails, which used to read as "nothing unpushed" and
    left the page waiting forever for a build of a commit GitHub never got.
    Without an upstream, count what no origin branch contains instead.
    """
    has_upstream, _, _ = run(["git", "rev-parse", "--verify", "--quiet", f"refs/remotes/origin/{branch}"])
    if has_upstream:
        ok, out, _ = run(["git", "rev-list", "--count", f"origin/{branch}..HEAD"])
    else:
        ok, out, _ = run(["git", "rev-list", "--count", "HEAD", "--not", "--remotes=origin"])
    return int(out) if ok and out.isdigit() else 0


BATTERY_HELPER = HERE / "battery_mac.py"
BATTERY_LINUX_HELPER = HERE / "battery_linux.py"
BATTERY_PYTHON = HERE / ".venv" / "bin" / "python"
KEYBOARD_NAMES = ("Eyelash Corne", "Photon")
KEYBOARD_NAME = KEYBOARD_NAMES[0]


class BatteryBridge:
    """Runs the platform's Bluetooth helper and keeps its latest report.

    Linux uses busctl with bare Python; macOS uses CoreBluetooth through pyobjc
    in the private .venv created by serve.sh.
    """

    RESTART_AFTER_S = 10

    def __init__(self):
        self.lock = threading.Lock()
        self.proc = None
        self.report = None
        self.started = float("-inf")

    @staticmethod
    def unavailable_reason():
        if sys.platform.startswith("linux"):
            return None if shutil.which("busctl") else "Install systemd's busctl to read Bluetooth status on Linux."
        if sys.platform != "darwin":
            return "Bluetooth status is supported on Linux and macOS. USB editing is still available."
        if not BATTERY_PYTHON.exists():
            return "run serve.sh once to install the Bluetooth helper"
        return None

    def status(self):
        reason = self.unavailable_reason()
        if reason:
            return {"state": "unavailable", "reason": reason, "levels": {}}
        with self.lock:
            stopped = self.proc is None or self.proc.poll() is not None
            if stopped and time.monotonic() - self.started > self.RESTART_AFTER_S:
                self._start()
            return self.report or {"state": "starting", "levels": {}}

    def _start(self):
        self.started = time.monotonic()
        linux = sys.platform.startswith("linux")
        self.proc = subprocess.Popen(
            [sys.executable if linux else str(BATTERY_PYTHON), "-I",
             str(BATTERY_LINUX_HELPER if linux else BATTERY_HELPER), *KEYBOARD_NAMES],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        # Drain stderr as it comes so a chatty helper can never block on a full pipe.
        errors = collections.deque(maxlen=5)
        threading.Thread(target=errors.extend, args=(self.proc.stderr,), daemon=True).start()
        threading.Thread(target=self._follow, args=(self.proc, errors), daemon=True).start()

    def _follow(self, proc, errors):
        for line in proc.stdout:
            try:
                report = json.loads(line)
            except ValueError:
                continue
            with self.lock:
                self.report = report
        proc.wait()
        with self.lock:
            if self.proc is proc:
                self.report = {
                    "state": "error",
                    "reason": errors[-1].strip() if errors else "the Bluetooth helper stopped",
                    "levels": (self.report or {}).get("levels", {}),
                }

    def stop(self):
        with self.lock:
            if self.proc and self.proc.poll() is None:
                self.proc.terminate()


BATTERY = BatteryBridge()
BLUETOOTH = BluetoothBridge()


class StudioHandler(SimpleHTTPRequestHandler):
    @property
    def corne_tools(self):
        return getattr(self.server, "corne_tools", False)

    def _corne_route_disabled(self, route):
        if route not in CORNE_ROUTES or self.corne_tools:
            return False
        self._json(404, {"error": "Start kmap with --corne-tools to use the Eyelash Corne project tools."})
        return True

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def log_request(self, code="-", size="-"):
        # The Bluetooth long poll carries its session in the query string.
        self.log_message("%s %s %s %s", self.command, self.path.partition("?")[0], code, size)

    def _json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass  # A tab may cancel its long poll while closing the editor.

    def do_GET(self):
        route = self.path.split("?")[0]
        if self._corne_route_disabled(route):
            return
        if route == "/api/config":
            self._json(200, {"corneTools": self.corne_tools})
            return
        if route == "/api/bluetooth/events":
            try:
                query = parse_qs(urlsplit(self.path).query)
                self._json(200, BLUETOOTH.poll(query.get("session", [""])[0], int(query.get("after", ["0"])[0])))
            except (ValueError, RuntimeError) as exc:
                self._json(409, {"error": str(exc)})
            return
        if route == "/api/repo":
            self.api_repo_status()
            return
        if route == "/api/run":
            self.api_run_status()
            return
        if route == "/api/battery":
            self._json(200, {**BATTERY.status(), **bluetooth_editor_status()})
            return
        if route == "/api/keymap":
            if not KEYMAP.is_file():
                self._json(404, {"error": f"{KEYMAP} not found"})
                return
            self._json(200, {"path": str(KEYMAP), "text": KEYMAP.read_text()})
            return
        super().do_GET()

    def do_POST(self):
        route = self.path.split("?")[0]
        if self._corne_route_disabled(route):
            return
        body = self._local_json()
        if body is None:
            return
        if route.startswith("/api/bluetooth/"):
            try:
                if route == "/api/bluetooth/connect":
                    device = body.get("device")
                    result = BLUETOOTH.connect(device, body.get("handoff"))
                elif route == "/api/bluetooth/write":
                    result = BLUETOOTH.write(body.get("session"), body.get("data"))
                elif route == "/api/bluetooth/disconnect":
                    result = BLUETOOTH.disconnect(body.get("session"))
                else:
                    self._json(404, {"error": "No such Bluetooth action."})
                    return
                self._json(200, result)
            except EditorBusy as exc:
                self._json(409, {"error": str(exc), "handoff": exc.handoff})
            except (OSError, ValueError, RuntimeError) as exc:
                self._json(409, {"error": str(exc)})
            return
        if route == "/api/commit-push":
            self.api_commit_push(body)
            return
        if route == "/api/flash":
            self.api_flash(body)
            return
        self._json(404, {"error": "no such endpoint"})

    def do_PUT(self):
        route = self.path.split("?")[0]
        if self._corne_route_disabled(route):
            return
        if route != "/api/keymap":
            self._json(404, {"error": "no such endpoint"})
            return

        payload = self._local_json()
        if payload is None:
            return
        text = payload.get("text")
        if not isinstance(text, str) or "zmk,keymap" not in text:
            # A keymap without its own compatible string is a truncated or
            # wrong payload; refuse rather than clobber the source of truth.
            self._json(400, {"error": "payload does not look like a ZMK keymap"})
            return

        # Concurrent requests must never share a partially written file.
        try:
            data = text.encode("utf-8")
            with tempfile.TemporaryDirectory(dir=KEYMAP.parent) as directory:
                temp = Path(directory) / KEYMAP.name
                temp.write_bytes(data)
                if KEYMAP.exists():
                    shutil.copymode(KEYMAP, temp)
                temp.replace(KEYMAP)
        except UnicodeError:
            self._json(400, {"error": "Expected UTF-8 keymap text."})
            return
        except OSError as exc:
            self._json(500, {"error": f"Could not save keymap: {exc.strerror}"})
            return
        self._json(200, {"path": str(KEYMAP), "bytes": len(data)})

    def _local_json(self):
        port = self.server.server_port
        origin = self.headers.get("Origin")
        if origin and origin not in {f"http://localhost:{port}", f"http://127.0.0.1:{port}"}:
            self._json(403, {"error": "Open the local kmap page to make changes."})
            return None
        if self.headers.get_content_type() != "application/json":
            self._json(415, {"error": "Expected application/json."})
            return None
        try:
            body = self._body()
        except (ValueError, RecursionError):
            body = None
        if not isinstance(body, dict):
            self._json(400, {"error": "Expected a JSON object."})
            return None
        return body

    def _body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= MAX_WRITE_BYTES:
            raise ValueError("Invalid body length")
        data = self.rfile.read(length)
        if len(data) != length:
            raise ValueError("Incomplete body")
        return json.loads(data)

    # --- apply pipeline: commit, push, wait for CI, flash ------------------

    def api_repo_status(self):
        ok, branch, err = run(["git", "rev-parse", "--abbrev-ref", "HEAD"])
        if not ok:
            self._json(500, {"error": err or "not a git repository"})
            return
        _, head, _ = run(["git", "rev-parse", "HEAD"])
        _, changed, _ = run(["git", "status", "--porcelain", "--", str(KEYMAP)])
        _, worktree_changed, _ = run(["git", "status", "--porcelain"])
        self._json(200, {
            "branch": branch,
            "head": head,
            "keymapDirty": bool(changed),
            "worktreeDirty": bool(worktree_changed),
            "unpushed": unpushed_count(branch),
            "bootloader": str(bootloader_volume() or ""),
        })

    def api_commit_push(self, payload):
        message = payload.get("message", "Update combos via kmap")
        if not isinstance(message, str) or not message.strip() or "\x00" in message:
            self._json(400, {"error": "empty commit message"})
            return

        _, branch, _ = run(["git", "rev-parse", "--abbrev-ref", "HEAD"])
        if branch in ("HEAD", ""):
            self._json(400, {"error": "detached HEAD; check out a branch first"})
            return

        # Only ever stage the keymap: never sweep up unrelated work.
        ok, _, err = run(["git", "add", "--", str(KEYMAP)])
        if not ok:
            self._json(500, {"error": f"git add failed: {err}"})
            return

        staged_ok, _, _ = run(["git", "diff", "--cached", "--quiet", "--", str(KEYMAP)])
        if staged_ok:
            # Nothing new to commit is fine when earlier commits still need to
            # reach GitHub: push those, so there is a build to wait for.
            if unpushed_count(branch) == 0:
                self._json(400, {"error": "no keymap changes to commit"})
                return
        else:
            ok, out, err = run(["git", "commit", "-m", message.strip(), "--", str(KEYMAP)])
            if not ok:
                self._json(500, {"error": f"git commit failed: {err or out}"})
                return

        ok, out, err = run(["git", "push", "origin", f"HEAD:{branch}"], timeout=180)
        if not ok:
            self._json(500, {"error": f"git push failed: {err or out}", "hint": "the commit is local; push it yourself or pick another branch"})
            return

        _, head, _ = run(["git", "rev-parse", "HEAD"])
        self._json(200, {"branch": branch, "sha": head, "message": message})

    def api_run_status(self):
        from urllib.parse import parse_qs, urlparse
        sha = parse_qs(urlparse(self.path).query).get("sha", [""])[0]
        if not sha:
            self._json(400, {"error": "missing sha"})
            return

        ok, out, err = run([
            "gh", "run", "list", "--workflow", "build.yml", "--commit", sha,
            "--limit", "10", "--json",
            "databaseId,headSha,status,conclusion,workflowName,url,createdAt",
        ])
        if not ok:
            self._json(500, {
                "error": f"Cannot read GitHub Actions: {err}",
                "hint": "Sign in once with gh auth login -h github.com, then try again",
            })
            return

        runs = [
            r for r in json.loads(out or "[]")
            if r["headSha"] == sha and r["workflowName"] == WORKFLOW_NAME
        ]
        if not runs:
            self._json(200, {"state": "pending", "detail": "no build queued for this commit yet"})
            return

        latest = runs[0]
        self._json(200, {
            "state": latest["status"],
            "conclusion": latest["conclusion"],
            "runId": latest["databaseId"],
            "url": latest["url"],
        })

    def api_flash(self, payload):
        run_id = payload.get("runId")
        expected_sha = payload.get("sha")
        half = payload.get("half")
        kind = payload.get("kind", "firmware")
        if (type(run_id) is not int or run_id <= 0 or not isinstance(expected_sha, str)
                or len(expected_sha) != 40 or any(c not in "0123456789abcdef" for c in expected_sha)):
            self._json(400, {"error": "expected a runId and full commit sha"})
            return
        if half not in ("left", "right"):
            self._json(400, {"error": 'half must be "left" or "right"'})
            return
        if kind not in ("firmware", "settings_reset"):
            self._json(400, {"error": 'kind must be "firmware" or "settings_reset"'})
            return

        ok, out, err = run([
            "gh", "run", "view", str(run_id), "--json",
            "headSha,status,conclusion,workflowName",
        ])
        if not ok:
            self._json(500, {"error": f"Cannot verify build: {err or out}"})
            return
        try:
            build = json.loads(out)
        except ValueError:
            self._json(500, {"error": "GitHub returned invalid build data"})
            return
        if (build.get("headSha") != expected_sha or build.get("workflowName") != WORKFLOW_NAME
                or build.get("status") != "completed" or build.get("conclusion") != "success"):
            self._json(409, {"error": "build is not a successful build of the selected commit"})
            return

        if kind == "settings_reset":
            firmware_name = FIRMWARE_SETTINGS_RESET
        else:
            firmware_name = FIRMWARE_LEFT if half == "left" else FIRMWARE_RIGHT
        half_label = "left" if half == "left" else "right"

        volume = bootloader_volume()
        if volume is None:
            self._json(409, {
                "error": "Expected exactly one nice!nano bootloader drive",
                "hint": f"Mount only the Eyelash Corne {half_label} half in bootloader mode, then try again.",
            })
            return

        with tempfile.TemporaryDirectory() as tmp:
            ok, out, err = run(
                ["gh", "run", "download", str(run_id), "-n", "firmware", "-D", tmp], timeout=300,
            )
            if not ok:
                self._json(500, {"error": f"artifact download failed: {err or out}"})
                return

            firmware = next(
                (p for p in Path(tmp).rglob("*.uf2") if p.name == firmware_name),
                None,
            )
            if firmware is None:
                self._json(500, {"error": f"{firmware_name} not in the artifact"})
                return

            if bootloader_volume() != volume:
                self._json(409, {"error": "The bootloader drive changed during download. Check the connected half and retry."})
                return

            try:
                write_uf2(firmware, volume / firmware_name)
            except OSError as exc:
                if not rebooted_after_copy(volume):
                    self._json(500, {
                        "error": f"copy failed: {exc}",
                        "hint": f"the bootloader drive is still mounted, so the {half_label} half did not take the firmware. Try again",
                    })
                    return
                self._json(200, {
                    "flashed": firmware_name, "half": half, "volume": str(volume),
                    "note": "The keyboard rebooted as the copy finished, which is normal.",
                })
                return

        self._json(200, {"flashed": firmware_name, "half": half, "volume": str(volume)})


def main():
    parser = argparse.ArgumentParser(description="Run kmap")
    parser.add_argument("port", nargs="?", type=int, default=8182)
    parser.add_argument("--open", action="store_true", dest="open_browser")
    parser.add_argument("--corne-tools", action="store_true", help="enable this checkout's Eyelash Corne combos and firmware tools")
    args = parser.parse_args()
    port = args.port
    handler = partial(StudioHandler, directory=str(HERE))
    url = f"http://localhost:{port}/"
    try:
        server = ThreadingHTTPServer(("127.0.0.1", port), handler)
    except OSError as exc:
        if exc.errno != errno.EADDRINUSE:
            raise
        print(f"Port {port} is in use. Try ./bin/run {port + 1} instead.", file=sys.stderr)
        sys.exit(1)
    server.corne_tools = args.corne_tools
    print(f"kmap: {url}")
    if args.corne_tools:
        print(f"Corne combos file: {KEYMAP}")
    if args.open_browser:
        # The server binds above; launch after serve_forever begins accepting.
        threading.Timer(0.5, webbrowser.open, args=(url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        BATTERY.stop()
        BLUETOOTH.stop()
        server.server_close()


if __name__ == "__main__":
    main()

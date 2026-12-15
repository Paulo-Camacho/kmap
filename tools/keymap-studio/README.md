# kmap

A local editor for keyboards running ZMK Studio firmware. On Linux, kmap opens
any board with a working Studio USB serial port or Bluetooth Studio service.
Keymap changes take effect on the next keypress. Press **Save** to keep them
after a restart.

The default launch is for live Studio editing. The optional Eyelash Corne
combo and firmware tools require the explicit `--corne-tools` flag.

No `npm install`, no bundler, no `node_modules`, and no external downloads for the Linux editor,
consistent with the vendoring policy in [VENDOR.md](../../VENDOR.md).

## Linux quick start over USB

USB editing needs Python 3, a Chromium browser with Web Serial, and a keyboard
running ZMK Studio firmware with USB enabled. On a split board, use a data cable
on the central half. For Eyelash Corne, use the left half built from the
`eyelash_corne_studio_left` target in [build.yaml](../../build.yaml).

From the repository root, start the local server:

```bash
python3 tools/keymap-studio/serve.py
```

Open <http://localhost:8182/> in Chromium and choose **USB**. Pick
your keyboard’s serial port in the browser prompt. If the port fails to open,
check [Linux serial access](#linux-serial-access).

USB editing uses Python’s standard library and the browser. BlueZ and Python
GObject/Gio are only needed for Bluetooth editing. The optional Iosevka Nerd
Font Mono adds icons, and the system monospace font works without it.

## Other ways to start kmap

Run `./bin/run` to open the editor in your default browser. If port 8182 is in
use, choose another port with `./bin/run 9000`. Press **Ctrl+C** in the server
terminal to stop it. The optional mise configuration makes `run` a shortcut
for `./bin/run`.

### Linux serial access

The keyboard shows up as `/dev/ttyACM0` (or `ttyACM1`), owned by the `uucp` group
on Arch-based distros (`dialout` on Debian/Ubuntu). The browser can't open it until
your user is in that group:

```bash
sudo usermod -aG uucp "$USER"      # Debian/Ubuntu: dialout instead of uucp
# then log out and back in (or reboot) so the new group applies
```

For the flash steps, the bootloader drive (`NICENANO`) has to be mounted. An
automounter such as udiskie or a desktop file manager mounts it under
`/run/media/$USER/` or `/media/$USER/`, which the server checks. Without one,
mount it yourself: `udisksctl mount -b /dev/sdX` (`lsblk` shows which device).

> `file:///…/index.html` will **not** work: WebSerial needs a secure context, and
> a `file://` page is not one. It has to be served over `http://localhost`.

## Use

When Studio sends the layout, the preview shows your board as the keymap loads.
If Studio is locked, follow the unlock instructions on screen. On Linux, pair the keyboard in your Bluetooth settings
and choose **Bluetooth**. This uses the existing BlueZ connection
and requires system Python GObject/Gio (`python-gobject` on Arch/Omarchy or
`python3-gi` on Debian/Ubuntu). The keyboard’s central half must run Studio
firmware with `CONFIG_ZMK_STUDIO_TRANSPORT_BLE=y`. The Corne Studio build
already enables it. Bluetooth battery levels appear separately from the editing
connection.
If another tab has the editor, choose **Use this tab** to move the session here.
To unlock Photon (stock CannonKeys keymap), hold **Fn** and **Right Alt**, then tap **Enter**. Do it while kmap shows the editor as locked; it loads the keymap as soon as Photon unlocks. Do not tap Left Ctrl instead of Enter: Fn + Right Alt + Left Ctrl starts Photon's bootloader.
On the Corne, use the top-left key on the Fn layer if prompted. Disconnecting the editor
leaves the keyboard's typing connection intact.

For USB editing, use a data cable on the board's Studio USB port. On a split
board, use the central half. Choose **USB** and pick the keyboard's serial port
from the browser prompt (on macOS it appears as a
`usbmodem` device; there are usually two, and the studio RPC port is the one that
answers, so if the first choice times out, try the other).

If USB power is attached while editing over Bluetooth, select Bluetooth output
on the keyboard (`&out OUT_BLE`). ZMK serves Studio on the selected output.
If Studio does not respond, the app closes its editor session and explains this
instead of leaving a half-open connection. Native Bluetooth editing currently
supports Linux; macOS retains Bluetooth battery monitoring and USB editing.

Then:

- Pick a layer from the pictures on the left, then click a key. The tray slides
  up with a standard keyboard: click what the key should do, or drag it onto any
  key. It takes effect on the next keypress, and the tray moves on to the next
  key. **Esc** closes it.
- **When tapped** and **When held** are the two halves of a key. Choose one, then
  pick what it does. **With** adds Ctrl, Shift, Alt or Super to the next key you
  pick.
- **Find a key** searches every key and every action the firmware has. **more…**
  opens the full form, for actions with values to fill in.
- A dot marks each key that is not saved yet, and the top bar counts them.
  **Save** writes them to flash; **Undo** goes back to the last saved keymap.
- If the editor disconnects, reconnect to read the keyboard’s current keymap
  and check which changes are still unsaved.
- Click the keyboard name in the header to switch directly to another available
  Bluetooth Studio board or choose a different USB port. If there are unsaved
  edits, you can cancel the switch and save them first. Switching leaves the old
  keyboard’s live edits in place until it restarts.
- **Add a layer** is under the layers. The dots on the current layer rename, duplicate,
  move or remove it. **Duplicate…** copies every key into a new layer at the end of the
  list and names it; use **Move up** if you want it elsewhere. Double-clicking a layer or
  pressing F2 on it also renames it. Like key edits, these stay unsaved until **Save**.
- Results appear as a short notice.

The menu has **Test keys**, **Refresh keymap**, **Activity**, and the theme.
Arrow keys move around the board, the tray and the layers. Enter or Space picks.

### Eyelash Corne project mode

The [Eyelash Corne](../../LAYOUT.md) uses different firmware from the standard
Corne. Only use these builds on the matching hardware. The GitHub build and
flash workflow needs a Git checkout with an `origin` remote, GitHub Actions
enabled, and a signed-in GitHub CLI. The live editor works without Git.

Start the server with `python3 tools/keymap-studio/serve.py --corne-tools`
or `./bin/run --corne-tools`. The menu adds **Corne combos** and **Corne firmware**
for this checkout. A mark on the menu means a project change or build needs
attention. Firmwares in this workflow target the Eyelash Corne on nice!nano v2.
Mount only the intended half in bootloader mode before flashing.

## Combos

Combos are **not** part of the ZMK Studio protocol: the device cannot report or
accept them over RPC. They are devicetree, living in `config/eyelash_corne.keymap`,
so the Combos panel reads and writes that file through the server's `/api/keymap`
endpoint. **A combo change only takes effect after a rebuild and flash**, unlike
every other edit in this tool, which is live.

- Select a combo to highlight its keys on the Corne source layout.
- **Edit** or **New combo**, then click keys on the board to choose the positions
  (numbered in press order) and fill in the binding, e.g. `&kp ESCAPE`. You do
  **not** need USB for this: **New combo** shows a static Eyelash Corne layout from
  the repo, and you can type positions manually (e.g. `23 24`) if you prefer.
- The binding field suggests common actions and behaviors declared in your keymap.
- Leaving every layer unticked means the combo is active on all layers, which is
  how ZMK reads a missing `layers` property.
- Properties the parser does not recognise are carried through untouched, and an
  unchanged round-trip rewrites the file byte-for-byte.

This build sets `CONFIG_ZMK_STUDIO_LOCKING=n`, so no unlock gesture is needed. If
you re-enable locking, the device answers with `UNLOCK_REQUIRED` until unlocked.

Edits made here live in the keyboard's settings partition and **override**
`config/eyelash_corne.keymap` until the settings are reset. Treat the `.keymap`
file as the source of truth: once you settle on a layout, mirror the change back
into it and rebuild, or a later `settings_reset` flash will silently undo your work.

## Battery

The top bar shows the level beside the keyboard's name, left half then right on a
split keyboard, whenever it is connected to this laptop. The page checks every five
seconds; click the level to check now, or hover over it for the details. Bluetooth detection does not require USB or a
browser device chooser. Connecting the editor loads the live keymap separately.

`serve.py` selects a native helper, and the page polls `/api/battery`:

- **Linux:** `battery_linux.py` reads BlueZ through `busctl` (included with systemd,
  including on Omarchy). It uses the existing Bluetooth connection, reads both
  Battery services, and identifies the right half by ZMK's `Peripheral 0`
  descriptor. It requires no Python packages, pairing changes, or root access in
  a normal desktop session. Renaming the device's Bluetooth alias is supported.
- **macOS:** `battery_mac.py` uses CoreBluetooth because Chrome's Bluetooth chooser
  skips keyboards already held by the system as HID devices. `serve.sh` installs
  `pyobjc-framework-CoreBluetooth` into `tools/keymap-studio/.venv` on first run.
  Allow Bluetooth for your terminal app in System Settings › Privacy & Security
  › Bluetooth if prompted, then restart `serve.sh`.
- No firmware change is needed: the left half re-publishes the right half's level
  (`CONFIG_ZMK_SPLIT_BLE_CENTRAL_BATTERY_LEVEL_PROXY`). The right half shows `--`
  until the left half has fetched its first reading.
- A dimmed level means the keyboard dropped off (asleep, or on another BT profile);
  it shows the last one seen, with the time when available.
- A connected keyboard remains visible even if battery reads are unavailable.
  Missing readings show `--`; Bluetooth errors and unsupported platforms stay
  visible with an explanation instead of hiding the keyboard.

### Charging and USB power

Hovering over the battery level shows each half's power source: USB powered, on
battery, or unknown. It reports the hardware's VBUS detector.
The nice!nano v2 charger status signal only drives its charge LED, so software
cannot distinguish active charging from a full battery. See the controller's
[official schematic](https://nicekeyboards.com/docs/nice-nano/pinout-schematic/).
The app therefore labels USB power explicitly and preserves an unknown charging
state instead of deriving one from the battery percentage.

This telemetry needs a one-time build and flash of **both** halves with
`CONFIG_CORNE_POWER_TELEMETRY=y` (enabled in both shield configs). Keep saved
settings; a settings reset is not required. The local module in
`src/power_telemetry.c` relays the right half's power state to the left and
exposes a read-only encrypted GATT characteristic. Until the firmware is flashed,
percentages and Bluetooth editing still work, and power labels remain unavailable.
Plugging either half in or out shows on the page within a few seconds, without a
reload: the right half sends its state within 2 seconds of a change (and every 10
seconds otherwise), and the studio reads it about once a second. The right state
expires after 35 seconds without a report. Offline readings are marked as last
seen. macOS reads the same telemetry when present.

## Typing test

**Test keys** (in the menu, while connected) listens to the browser's keyboard events
(which is exactly what the keyboard is sending as a HID device) and lights up the
matching keys on the board, with a readout of the last ten presses and the
positions they landed on. Keystrokes are swallowed while it runs, so nothing types
into the page.

A key shown as *not on this layer* means the HID usage that arrived is not bound
anywhere on the layer you are viewing: it came from another layer, a combo, or a
key whose binding differs from what the board shows. Layer keys (`&mo`) and other
behaviors that send no HID usage never appear, because the browser only sees what the
keyboard actually types.

## Applying combos

Because combos are compiled in, **Firmware** (in the menu) runs the whole
pipeline from the page:

1. **Commit & push**: stages *only* `config/eyelash_corne.keymap`, commits it with
   your message, and pushes the current branch. Other modified files are never
   swept in. Pushing `main` is blocked by a repository ruleset, so work on a branch.
   If the keymap is clean but local commits were never pushed, the same button
   becomes **Push**, since GitHub can only build what it has.
2. **CI build**: polls GitHub Actions every 10s for the build of that exact commit
   and reports success, failure or a link to the run. After a failure,
   **Check again** re-reads the same commit (e.g. once you re-run the job).
### Remove all combos but keep keybinds

Combos exist only in the compiled firmware (`combos { … }` in the keymap file), not
in the Studio settings partition. To wipe combos and leave layer bindings alone:

1. In the Combos panel, delete every combo (or remove the whole `combos` node in the
   file) and save.
2. **Commit & push**, wait for CI.
3. On the Firmware steps, click **Keep settings & continue** (do **not** flash
   `settings_reset`).
4. **Flash left** and **Flash right** from that build.

Your USB/Studio keybind overrides stay in flash; only combo behavior changes.

3. **Settings reset (both halves, optional)**: from the same CI zip, flash
   `settings_reset-nice_nano_v2-zmk.uf2` to the **left**, then the **right**
   (USB + double-tap reset each time). This erases Studio-saved layer bindings,
   RGB/backlight prefs, Bluetooth bonds, and other flash settings so the keyboard
   matches the compiled keymap and your new combos, not an older live edit.
   Bluetooth stays off until you flash normal firmware again; re-pair hosts afterward.
4. **Flash left**: double-tap reset on the **left** half; copies
   `eyelash_corne_studio_left.uf2` from the CI artifact.
5. **Flash right**: plug in the **right** half, double-tap reset, **Flash right**
   (`eyelash_corne_right … .uf2`). **Required for combo changes** on keys like N, M,
   ,, . The old left-only flash left stale combos on the right half.

**Reset saved keymap over USB** (optional, while connected) calls the Studio RPC that
drops only keymap overrides in flash. It is **not** a substitute for flashing
`settings_reset` on both halves when you want a clean slate.

Needs `git` and an authenticated `gh` CLI.

## Flashing a firmware change already pushed to GitHub

**Firmware** can also use the CI build of the current
commit without making another keymap commit. This is the path for firmware code
changes such as per-half USB power reporting. Commit and push those source
changes first: the website's **Commit & push** button only stages
`config/eyelash_corne.keymap`, so it does not publish changes to firmware code.
**Use existing build** cannot include uncommitted local changes.

For this power update, the firmware files can be published from the repository
root with these commands (use a development branch rather than protected `main`):

```bash
git add CMakeLists.txt Kconfig src/power_telemetry.c zephyr/module.yml \
  boards/shields/eyelash_corne/eyelash_corne_left.conf \
  boards/shields/eyelash_corne/eyelash_corne_right.conf
git commit -m "Report USB power for both keyboard halves"
git push
```

These commands publish the firmware update; the local app changes can remain in
your checkout. If the firmware changes were already committed, just push that
commit instead.

1. Start the local app with `./bin/run --corne-tools` and open
   `http://localhost:8182/` in a browser.
2. Open **Firmware** and click **Use existing build**. The app selects the GitHub Actions run
   for that exact pushed commit and waits for a successful build.
3. Connect the **left** half over USB and double-tap its reset button. When the
   `NICENANO` bootloader drive appears, click **Flash left** and confirm that the
   connected half is the left one. The app downloads and copies only
   `eyelash_corne_studio_left.uf2`.
4. For the per-half USB power update, connect the **right** half by USB,
   double-tap reset, mount its `NICENANO` drive, then choose **Flash right**.
   Both halves need this update, even if the page calls the right update optional.
   Keep saved settings; do not flash `settings_reset`.
5. Reconnect over Bluetooth and refresh the page and hover over the battery level to see each half's power source.

Locally built files in `build/power-telemetry/` are separate from GitHub builds;
the website cannot install them directly. To use those files now, copy
`eyelash_corne_studio_left.uf2` to the left half's `NICENANO` drive and
`eyelash_corne_right.uf2` to the right half's drive, entering the bootloader on
each half as described above.

The app needs one-time GitHub CLI authentication (`gh auth login -h github.com`)
to read Actions artifacts. It will show an authentication error if that login is
missing or expired. It cannot press the keyboard's physical reset button or tell
left and right bootloader drives apart, so confirm the connected half before
flashing. macOS's own Bluetooth menu shows only the left half's level; the
top bar in kmap shows both (see [Battery](#battery)).

## Layout

| File | Role |
|------|------|
| `proto.js` | Minimal protobuf wire codec (varint, length-delimited, zigzag) |
| `framing.js` | SOF/ESC/EOF framing, mirroring `vendor/zmk/app/src/studio/msg_framing.c` |
| `messages.js` | Encoders and decoders for the `zmk.core` / `zmk.behaviors` / `zmk.keymap` subsystems |
| `client.js` | USB/Bluetooth Studio client, request queue, response correlation, notifications |
| `bluetooth.js` | Browser-side Bluetooth editor session and ordered indication stream |
| `bluetooth_bridge.py` | Single-owner native editor session, write acknowledgements, expiry |
| `studio_linux.py` | Persistent Gio/BlueZ connection for Studio GATT writes and indications |
| `keycodes.js` | HID usage tables and the `(mods << 24) \| (page << 16) \| id` keycode packing |
| `battery.js` | Polls `/api/battery` for connection status and battery levels |
| `battery_linux.py` | Linux BlueZ helper that detects the connected keyboard and reads both batteries |
| `battery_mac.py` | macOS CoreBluetooth helper that reads both halves' Battery services |
| `app.js` | UI: layers, the board, the tray, combos, and firmware |
| `tray.js` | The tray's keyboard, and how tapping and holding map onto the firmware's actions |
| `combos.js` | Parses and rewrites the `combos` node of the .keymap devicetree |
| `bindings.js` | Combo binding suggestions and short descriptions for the live action picker |
| `serve.py` | Local static server, no-store headers, the `/api/keymap` endpoint, and the commit/build/flash pipeline |
| `test.js` | Offline protocol and combo tests, no hardware required |

The message definitions this implements are vendored at
[`vendor/zmk-studio-messages/proto/zmk/`](../../vendor/zmk-studio-messages/proto/zmk).
If those protos change, update `messages.js` to match.

## Tests

Run the [offline test suite](../../README.md#run-the-tests) from the project root.
The board tests use real layout geometry from the bundled ZMK sources with
simulated bindings and fragmented USB replies. The client tests cover timeouts,
disconnects, and switching keyboards. Python tests exercise the local server,
Bluetooth bridge, and optional firmware workflow without touching a device.

`node tools/keymap-studio/test.js` builds device-shaped frames, runs them through
the real decoders, re-parses the tool's own requests the way the firmware would,
and round-trips the combo parser against the keymap.

## Not implemented

- The `zmk.custom` subsystem (field 100) used by the vendored `settings-rpc`,
  `ble-management` and `battery-history` modules. `client.js` surfaces those
  responses as raw bytes.
- Native Bluetooth keymap editing on macOS (Linux is supported).
- Live combo editing. The protocol has no combo messages, so the Combos panel
  edits the source file and needs a rebuild; it cannot push a combo to a running
  keyboard.
- `combos.js` handles the flat `name { prop = <…>; }` shape combos actually use,
  not devicetree in general: no macros, includes or nested nodes inside a combo.

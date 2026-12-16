# kmap

a local editor for keyboards running zmk studio firmware. on linux, kmap opens
any board with a working studio usb serial port or bluetooth studio service.
keymap changes take effect on the next keypress. press **save** to keep them
after a restart.

the default launch is for live studio editing. the optional eyelash corne
combo and firmware tools require the explicit `--corne-tools` flag.

no `npm install`, no bundler, no `node_modules`, and no external downloads for the linux editor,
consistent with the vendoring policy in [vendor.md](../../VENDOR.md).

## linux quick start over usb

usb editing needs python 3, a chromium browser with web serial, and a keyboard
running zmk studio firmware with usb enabled. on a split board, use a data cable
on the central half. for eyelash corne, use the left half built from the
`eyelash_corne_studio_left` target in [build.yaml](../../build.yaml).

from the repository root, start the local server:

```bash
python3 tools/keymap-studio/serve.py
```

open <http://localhost:8182/> in chromium and choose **usb**. pick
your keyboard’s serial port in the browser prompt. if the port fails to open,
check [linux serial access](#linux-serial-access).

usb editing uses python’s standard library and the browser. bluez and python
gobject/gio are only needed for bluetooth editing. the optional iosevka nerd
font mono adds icons, and the system monospace font works without it.

## other ways to start kmap

run `./bin/run` to open the editor in your default browser. if port 8182 is in
use, choose another port with `./bin/run 9000`. press **ctrl+c** in the server
terminal to stop it. the optional mise configuration makes `run` a shortcut
for `./bin/run`.

### linux serial access

the keyboard shows up as `/dev/ttyACM0` (or `ttyACM1`), owned by the `uucp` group
on arch-based distros (`dialout` on debian/ubuntu). the browser can't open it until
your user is in that group:

```bash
sudo usermod -aG uucp "$USER"      # Debian/Ubuntu: dialout instead of uucp
# then log out and back in (or reboot) so the new group applies
```

for the flash steps, the bootloader drive (`NICENANO`) has to be mounted. an
automounter such as udiskie or a desktop file manager mounts it under
`/run/media/$USER/` or `/media/$USER/`, which the server checks. without one,
mount it yourself: `udisksctl mount -b /dev/sdX` (`lsblk` shows which device).

> `file:///…/index.html` will **not** work: webserial needs a secure context, and
> a `file://` page is not one. it has to be served over `http://localhost`.

## use

when studio sends the layout, the preview shows your board as the keymap loads.
if studio is locked, follow the unlock instructions on screen. on linux, pair the keyboard in your bluetooth settings
and choose **bluetooth**. this uses the existing bluez connection
and requires system python gobject/gio (`python-gobject` on arch/omarchy or
`python3-gi` on debian/ubuntu). the keyboard’s central half must run studio
firmware with `CONFIG_ZMK_STUDIO_TRANSPORT_BLE=y`. the corne studio build
already enables it. bluetooth battery levels appear separately from the editing
connection.
if another tab has the editor, choose **use this tab** to move the session here.
to unlock photon (stock cannonkeys keymap), hold **fn** and **right alt**, then tap **enter**. do it while kmap shows the editor as locked; it loads the keymap as soon as photon unlocks. do not tap left ctrl instead of enter: fn + right alt + left ctrl starts photon's bootloader.
on the corne, use the top-left key on the fn layer if prompted. closing the
editor releases its studio subscription. if typing also stops, open **menu →
activity** to check the disconnect reason reported by bluez, then check the
keyboard in linux bluetooth settings.

for usb editing, use a data cable on the board's studio usb port. on a split
board, use the central half. choose **usb** and pick the keyboard's serial port
from the browser prompt (on macos it appears as a
`usbmodem` device; there are usually two, and the studio rpc port is the one that
answers, so if the first choice times out, try the other).

if usb power is attached while editing over bluetooth, select bluetooth output
on the keyboard (`&out OUT_BLE`). zmk serves studio on the selected output.
if studio does not respond, the app closes its editor session and explains this
instead of leaving a half-open connection. native bluetooth editing currently
supports linux; macos retains bluetooth battery monitoring and usb editing.

then:

- pick a layer from the pictures on the left, then click a key. the tray slides
  up with a standard keyboard: click what the key should do, or drag it onto any
  key. it takes effect on the next keypress, and the tray moves on to the next
  key. **esc** closes it.
- **tap** and **hold** are the two halves of a key. choose one, then
  pick what it does. **with** adds ctrl, shift, alt or super to the next key you
  pick.
- press **/** to search keys and actions while editing. use **↑** and **↓**
  to move through matches, **enter** to choose one, and **esc** to clear.
  in narrow windows, **show actions** switches from keys to layers, media
  and other actions. **more** opens the full action form, and **go back** returns
  to the key choices.
- **undo** (ctrl+z or cmd+z) steps back one key edit and selects that key on
  its layer. saving or reloading the keymap starts a fresh undo history.
- a dot marks each changed key. **save** writes the changes to flash.
  **undo all** asks before restoring the entire saved keymap, including layers
  and the physical layout. some firmware still reports unsaved changes after
  you undo the last key edit.
- if the editor disconnects, reconnect to read the keyboard’s current keymap
  and check which changes are still unsaved.
- click the keyboard name in the header to switch directly to another available
  bluetooth studio board or choose a different usb port. if there are unsaved
  edits, you can cancel the switch and save them first. switching leaves the old
  keyboard’s live edits in place until it restarts.
- **add a layer** is under the layers. the dots on the current layer rename, duplicate,
  move or remove it. **duplicate…** copies every key into a new layer at the end of the
  list and names it; use **move up** if you want it elsewhere. double-clicking a layer or
  pressing f2 on it also renames it. like key edits, these stay unsaved until **save**.
- results appear as a short notice.

the menu has **test keys**, **refresh keymap**, **activity**, and the theme.
arrow keys move around the board, the tray and the layers. enter or space picks.

### eyelash corne project mode

the [eyelash corne](../../LAYOUT.md) uses different firmware from the standard
corne. only use these builds on the matching hardware. the github build and
flash workflow needs a git checkout with an `origin` remote, github actions
enabled, and a signed-in github cli. the live editor works without git.

start the server with `python3 tools/keymap-studio/serve.py --corne-tools`
or `./bin/run --corne-tools`. the menu adds **corne combos** and **corne firmware**
for this checkout. a mark on the menu means a project change or build needs
attention. firmwares in this workflow target the eyelash corne on nice!nano v2.
mount only the intended half in bootloader mode before flashing.

## combos

combos are **not** part of the zmk studio protocol: the device cannot report or
accept them over rpc. they are devicetree, living in `config/eyelash_corne.keymap`,
so the combos panel reads and writes that file through the server's `/api/keymap`
endpoint. **a combo change only takes effect after a rebuild and flash**, unlike
every other edit in this tool, which is live.

- select a combo to highlight its keys on the corne source layout.
- **edit** or **new combo**, then click keys on the board to choose the positions
  (numbered in press order) and fill in the binding, e.g. `&kp ESCAPE`. you do
  **not** need usb for this: **new combo** shows a static eyelash corne layout from
  the repo, and you can type positions manually (e.g. `23 24`) if you prefer.
- the binding field suggests common actions and behaviors declared in your keymap.
- leaving every layer unticked means the combo is active on all layers, which is
  how zmk reads a missing `layers` property.
- properties the parser does not recognise are carried through untouched, and an
  unchanged round-trip rewrites the file byte-for-byte.

this build sets `CONFIG_ZMK_STUDIO_LOCKING=n`, so no unlock gesture is needed. if
you re-enable locking, the device answers with `UNLOCK_REQUIRED` until unlocked.

edits made here live in the keyboard's settings partition and **override**
`config/eyelash_corne.keymap` until the settings are reset. treat the `.keymap`
file as the source of truth: once you settle on a layout, mirror the change back
into it and rebuild, or a later `settings_reset` flash will silently undo your work.

## battery

the top bar shows the level beside the keyboard's name, left half then right on a
split keyboard, whenever it is connected to this laptop. the page checks every five
seconds; click the level to check now, or hover over it for the details. bluetooth detection does not require usb or a
browser device chooser. connecting the editor loads the live keymap separately.

`serve.py` selects a native helper, and the page polls `/api/battery`:

- **linux:** `battery_linux.py` reads bluez through `busctl` (included with systemd,
  including on omarchy). it uses the existing bluetooth connection, reads both
  battery services, and identifies the right half by zmk's `Peripheral 0`
  descriptor. it requires no python packages, pairing changes, or root access in
  a normal desktop session. renaming the device's bluetooth alias is supported.
- **macos:** `battery_mac.py` uses corebluetooth because chrome's bluetooth chooser
  skips keyboards already held by the system as hid devices. `serve.sh` installs
  `pyobjc-framework-CoreBluetooth` into `tools/keymap-studio/.venv` on first run.
  allow bluetooth for your terminal app in system settings › privacy & security
  › bluetooth if prompted, then restart `serve.sh`.
- no firmware change is needed: the left half re-publishes the right half's level
  (`CONFIG_ZMK_SPLIT_BLE_CENTRAL_BATTERY_LEVEL_PROXY`). the right half shows `--`
  until the left half has fetched its first reading.
- a dimmed level means the keyboard dropped off (asleep, or on another bt profile);
  it shows the last one seen, with the time when available.
- a connected keyboard remains visible even if battery reads are unavailable.
  missing readings show `--`; bluetooth errors and unsupported platforms stay
  visible with an explanation instead of hiding the keyboard.

### charging and usb power

hovering over the battery level shows each half's power source: usb powered, on
battery, or unknown. it reports the hardware's vbus detector.
the nice!nano v2 charger status signal only drives its charge led, so software
cannot distinguish active charging from a full battery. see the controller's
[official schematic](https://nicekeyboards.com/docs/nice-nano/pinout-schematic/).
the app therefore labels usb power explicitly and preserves an unknown charging
state instead of deriving one from the battery percentage.

this telemetry needs a one-time build and flash of **both** halves with
`CONFIG_CORNE_POWER_TELEMETRY=y` (enabled in both shield configs). keep saved
settings; a settings reset is not required. the local module in
`src/power_telemetry.c` relays the right half's power state to the left and
exposes a read-only encrypted gatt characteristic. until the firmware is flashed,
percentages and bluetooth editing still work, and power labels remain unavailable.
plugging either half in or out shows on the page within a few seconds, without a
reload: the right half sends its state within 2 seconds of a change (and every 10
seconds otherwise), and the studio reads it about once a second. the right state
expires after 35 seconds without a report. offline readings are marked as last
seen. macos reads the same telemetry when present.

## typing test

**test keys** (in the menu, while connected) listens to the browser's keyboard events
(which is exactly what the keyboard is sending as a hid device) and lights up the
matching keys on the board, with a readout of the last ten presses and the
positions they landed on. keystrokes are swallowed while it runs, so nothing types
into the page.

a key shown as *not on this layer* means the hid usage that arrived is not bound
anywhere on the layer you are viewing: it came from another layer, a combo, or a
key whose binding differs from what the board shows. layer keys (`&mo`) and other
behaviors that send no hid usage never appear, because the browser only sees what the
keyboard actually types.

## applying combos

because combos are compiled in, **firmware** (in the menu) runs the whole
pipeline from the page:

1. **commit & push**: stages *only* `config/eyelash_corne.keymap`, commits it with
   your message, and pushes the current branch. other modified files are never
   swept in. pushing `main` is blocked by a repository ruleset, so work on a branch.
   if the keymap is clean but local commits were never pushed, the same button
   becomes **push**, since github can only build what it has.
2. **ci build**: polls github actions every 10s for the build of that exact commit
   and reports success, failure or a link to the run. after a failure,
   **check again** re-reads the same commit (e.g. once you re-run the job).
### remove all combos but keep keybinds

combos exist only in the compiled firmware (`combos { … }` in the keymap file), not
in the studio settings partition. to wipe combos and leave layer bindings alone:

1. in the combos panel, delete every combo (or remove the whole `combos` node in the
   file) and save.
2. **commit & push**, wait for ci.
3. on the firmware steps, click **keep settings & continue** (do **not** flash
   `settings_reset`).
4. **flash left** and **flash right** from that build.

your usb/studio keybind overrides stay in flash; only combo behavior changes.

3. **settings reset (both halves, optional)**: from the same ci zip, flash
   `settings_reset-nice_nano_v2-zmk.uf2` to the **left**, then the **right**
   (usb + double-tap reset each time). this erases studio-saved layer bindings,
   rgb/backlight prefs, bluetooth bonds, and other flash settings so the keyboard
   matches the compiled keymap and your new combos, not an older live edit.
   bluetooth stays off until you flash normal firmware again; re-pair hosts afterward.
4. **flash left**: double-tap reset on the **left** half; copies
   `eyelash_corne_studio_left.uf2` from the ci artifact.
5. **flash right**: plug in the **right** half, double-tap reset, **flash right**
   (`eyelash_corne_right … .uf2`). **required for combo changes** on keys like n, m,
   ,, . the old left-only flash left stale combos on the right half.

**reset saved keymap over usb** (optional, while connected) calls the studio rpc that
drops only keymap overrides in flash. it is **not** a substitute for flashing
`settings_reset` on both halves when you want a clean slate.

needs `git` and an authenticated `gh` cli.

## flashing a firmware change already pushed to github

**firmware** can also use the ci build of the current
commit without making another keymap commit. this is the path for firmware code
changes such as per-half usb power reporting. commit and push those source
changes first: the website's **commit & push** button only stages
`config/eyelash_corne.keymap`, so it does not publish changes to firmware code.
**use existing build** cannot include uncommitted local changes.

for this power update, the firmware files can be published from the repository
root with these commands (use a development branch rather than protected `main`):

```bash
git add CMakeLists.txt Kconfig src/power_telemetry.c zephyr/module.yml \
  boards/shields/eyelash_corne/eyelash_corne_left.conf \
  boards/shields/eyelash_corne/eyelash_corne_right.conf
git commit -m "Report USB power for both keyboard halves"
git push
```

these commands publish the firmware update; the local app changes can remain in
your checkout. if the firmware changes were already committed, just push that
commit instead.

1. start the local app with `./bin/run --corne-tools` and open
   `http://localhost:8182/` in a browser.
2. open **firmware** and click **use existing build**. the app selects the github actions run
   for that exact pushed commit and waits for a successful build.
3. connect the **left** half over usb and double-tap its reset button. when the
   `NICENANO` bootloader drive appears, click **flash left** and confirm that the
   connected half is the left one. the app downloads and copies only
   `eyelash_corne_studio_left.uf2`.
4. for the per-half usb power update, connect the **right** half by usb,
   double-tap reset, mount its `NICENANO` drive, then choose **flash right**.
   both halves need this update, even if the page calls the right update optional.
   keep saved settings; do not flash `settings_reset`.
5. reconnect over bluetooth and refresh the page and hover over the battery level to see each half's power source.

locally built files in `build/power-telemetry/` are separate from github builds;
the website cannot install them directly. to use those files now, copy
`eyelash_corne_studio_left.uf2` to the left half's `NICENANO` drive and
`eyelash_corne_right.uf2` to the right half's drive, entering the bootloader on
each half as described above.

the app needs one-time github cli authentication (`gh auth login -h github.com`)
to read actions artifacts. it will show an authentication error if that login is
missing or expired. it cannot press the keyboard's physical reset button or tell
left and right bootloader drives apart, so confirm the connected half before
flashing. macos's own bluetooth menu shows only the left half's level; the
top bar in kmap shows both (see [battery](#battery)).

## layout

| file | role |
|------|------|
| `proto.js` | minimal protobuf wire codec (varint, length-delimited, zigzag) |
| `framing.js` | sof/esc/eof framing, mirroring `vendor/zmk/app/src/studio/msg_framing.c` |
| `messages.js` | encoders and decoders for the `zmk.core` / `zmk.behaviors` / `zmk.keymap` subsystems |
| `client.js` | usb/bluetooth studio client, request queue, response correlation, notifications |
| `bluetooth.js` | browser-side bluetooth editor session and ordered indication stream |
| `bluetooth_bridge.py` | single-owner native editor session, write acknowledgements, expiry |
| `studio_linux.py` | persistent gio/bluez connection for studio gatt writes and indications |
| `keycodes.js` | hid usage tables and the `(mods << 24) \| (page << 16) \| id` keycode packing |
| `battery.js` | polls `/api/battery` for connection status and battery levels |
| `battery_linux.py` | linux bluez helper that detects the connected keyboard and reads both batteries |
| `battery_mac.py` | macos corebluetooth helper that reads both halves' battery services |
| `app.js` | ui: layers, the board, the tray, combos, and firmware |
| `wordmark.js` | shared preview keycaps and readme logo. run `./scripts/render-icon.sh` from the project root with node and `rsvg-convert` to regenerate the svg and png |
| `tray.js` | the tray's keyboard, and how tapping and holding map onto the firmware's actions |
| `combos.js` | parses and rewrites the `combos` node of the .keymap devicetree |
| `bindings.js` | combo binding suggestions and short descriptions for the live action picker |
| `serve.py` | local static server, no-store headers, the `/api/keymap` endpoint, and the commit/build/flash pipeline |
| `test.js` | offline protocol and combo tests, no hardware required |

the message definitions this implements are vendored at
[`vendor/zmk-studio-messages/proto/zmk/`](../../vendor/zmk-studio-messages/proto/zmk).
if those protos change, update `messages.js` to match.

## tests

run the [offline test suite](../../README.md#run-the-tests) from the project root.
the board tests use real layout geometry from the bundled zmk sources with
simulated bindings and fragmented usb replies. the client tests cover timeouts,
disconnects, and switching keyboards. python tests exercise the local server,
bluetooth bridge, and optional firmware workflow without touching a device.

`node tools/keymap-studio/test.js` builds device-shaped frames, runs them through
the real decoders, re-parses the tool's own requests the way the firmware would,
and round-trips the combo parser against the keymap.

## not implemented

- the `zmk.custom` subsystem (field 100) used by the vendored `settings-rpc`,
  `ble-management` and `battery-history` modules. `client.js` surfaces those
  responses as raw bytes.
- native bluetooth keymap editing on macos (linux is supported).
- live combo editing. the protocol has no combo messages, so the combos panel
  edits the source file and needs a rebuild; it cannot push a combo to a running
  keyboard.
- `combos.js` handles the flat `name { prop = <…>; }` shape combos actually use,
  not devicetree in general: no macros, includes or nested nodes inside a combo.

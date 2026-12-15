[![MPLv2 License](https://img.shields.io/badge/license-MPLv2-blue.svg?style=flat-square)](https://www.mozilla.org/MPL/2.0/)

## goals
Kmap is a simple, fast, local and elegant program to edit your enthusiast level keyboard. it allows for quick keyboard remapping via a web browser interface. it strives for the goals listed below

Kmap should be: 

1. **easy to use**

  Kmap should be approachable, understandable, and inclusive.

2. **universally available**

  Kmap should run on every common computer. 

3. **should just work**

  Kmap is primarily about filling a hole where we believe there shouldn't be.

4. **everything else**

  there are many things we care about that don't make it on to the list. it
  is fine to optimize for these values, as long as they are not in conflict
  with the stated goals above.

## getting started

in root of project, run

```sh
./bin/run
```

open [localhost:8182](http://localhost:8182/) if the page doesn’t open
automatically. keep the terminal open while editing. press **ctrl+c** to stop.

| connection | what you need |
| --- | --- |
| **usb** | python 3, a browser with web serial such as chromium, and a usb data cable |
| **bluetooth** | python 3 with gobject/gio, bluez, `busctl`, and a paired, connected keyboard |

your firmware must enable **zmk studio** for the connection you choose and
provide a physical layout. on a split keyboard, connect to the central half.
if prompted, press the keyboard’s studio unlock binding.

## make it yours

1. **choose a layer and a key.** set what it does when tapped or held.
2. **try it immediately.** use **save** to keep changes after a restart or
**undo** to restore the last saved keymap.
3. **switch boards** from the keyboard name in the header. save any changes
you want to keep on the current board first.

kmap reads layouts and available actions from the connected keyboard.
the [offline tests](tools/keymap-studio/test_boards.mjs) simulate corne
(36 and 42 keys), lily58, sofle, glove80, and eyelash corne layouts.
hardware compatibility depends on the firmware installed on each board.

## go further

- [editor guide](tools/keymap-studio/%52%45%41%44%4d%45.md) · linux setup, permissions, and troubleshooting
- [eyelash corne tools](tools/keymap-studio/%52%45%41%44%4d%45.md#eyelash-corne-project-mode) · run `./bin/run --corne-tools` for source combos and firmware. this firmware is specific to the eyelash corne.
- [corne keymap](LAYOUT.md) · [firmware sources and attribution](VENDOR.md)

## run the tests

use python 3 and a recent node.js release. the tests run offline without a keyboard.

```sh
node tools/keymap-studio/test.js
node --test tools/keymap-studio/test_*.mjs
python3 -m unittest discover -s tools/keymap-studio
```

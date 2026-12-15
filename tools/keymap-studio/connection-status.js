// The browser can open a transport before the keyboard replies to Studio.
// Keep the exact error in Activity and give the guide a step and a next action.
export function describeStudioFailure(error, transport, phase) {
  const bluetooth = transport === "Bluetooth";
  const dropped = bluetooth && /not connected|bluetooth (?:link )?disconnected|bluetooth connection closed/i.test(error.message);
  if (bluetooth && /studio notifications stopped|bluetooth editor disconnected/i.test(error.message)) {
    return { transport, step: phase === "keymap" ? "keymap" : "connect", title: "Studio connection closed",
      help: "Your keyboard may still be connected to Linux. Open Bluetooth editing again." };
  }
  const hint = bluetooth
    ? "Wake the keyboard and check its connection in Linux Bluetooth settings. If it’s plugged in, select Bluetooth output."
    : "Check the data cable and choose the Studio serial port. Use the central half on a split keyboard.";
  if (phase === "keymap") {
    return { transport, step: "keymap", title: "Keymap read failed",
      help: dropped ? "The Bluetooth link dropped while reading. Reconnect to try again." : "Studio replied, but the keymap did not finish loading." };
  }
  if (dropped) {
    return { transport, step: "connect", title: "Bluetooth link dropped", help: hint };
  }
  if (phase === "handshake") {
    return { transport, step: "connect", title: `No Studio reply over ${transport}`, help: hint };
  }
  if (!bluetooth && ["NetworkError", "SecurityError"].includes(error.name)) {
    return { transport, step: "connect", title: "Could not open the USB port",
      help: "Close other editors using this port and check Linux serial access (uucp on Arch, dialout on Debian or Ubuntu)." };
  }
  return { transport, step: "connect", title: `Could not open ${transport}`, help: error.message };
}

// The header and workspace describe the same step. A usable Studio
// session takes precedence over any background Bluetooth discovery report.
export function connectionView({
  transport, connecting, switching, ready, locked, unlockHint, loading, failure,
  reconnecting, gap, bluetooth, bluetoothReady, device, serialSupported,
}) {
  const usbHint = serialSupported
    ? "For USB, use a data cable and choose the keyboard’s serial port. On a split board, use the central half."
    : "For USB, open kmap in a browser with Web Serial, such as Chromium.";
  const busy = (step, title, detail) => ({
    step, title, detail, badge: transport || "Connecting…", status: "busy",
    hint: "Keep your keyboard awake and connected.",
  });
  if (locked) return {
    step: "studio", title: "Unlock Studio", detail: unlockHint, badge: transport,
    status: "on", hint: "Your keymap will load automatically when Studio unlocks.",
  };
  if (loading) return busy("keymap", "Loading your keymap", loading.detail);
  if (ready) return { badge: transport, status: "on" };
  if (connecting) {
    if (transport) return busy("studio", "Connecting to Studio", "Waiting for the keyboard to reply…");
    if (connecting === "usb") return {
      ...busy("studio", "Connect over USB", "Choose the keyboard’s serial port in your browser."),
      badge: "Opening USB…", hint: "On a split keyboard, use a data cable on the central half.",
    };
    return { ...busy("studio", "Connecting to Studio", "Opening the Bluetooth connection…"), badge: "Bluetooth" };
  }
  if (switching) return busy("keyboard", "Switching keyboards", "Closing the previous connection…");
  if (transport && (failure || gap)) return {
    step: "keymap", status: "error", badge: transport,
    title: failure?.title ?? gap[0], detail: failure?.help ?? gap[1],
    retry: true, hint: "If the problem continues, check your keyboard’s Studio firmware.",
  };
  if (transport) return busy("keymap", "Loading your keymap", "Reading the keyboard layout…");
  if (failure) return {
    step: failure.step === "keymap" ? "keymap" : "studio", status: "error",
    title: failure.title, detail: failure.help, badge: "Disconnected",
    hint: failure.transport === "USB" ? "Check that your keyboard’s firmware supports ZMK Studio over USB." : usbHint,
  };
  let detail = serialSupported ? "Choose how to connect to ZMK Studio." : "Connect to ZMK Studio over Bluetooth.";
  let badge = bluetoothReady ? "Studio detected" : "Not connected";
  let status = "off";
  if (bluetooth.serverUnavailable) {
    detail = "Start the local kmap server to use Bluetooth.";
    badge = "Server offline";
    status = "error";
  } else if (bluetooth.state === "starting") {
    detail = "Checking for Bluetooth keyboards…";
    badge = "Searching…";
    status = "busy";
  } else if (!bluetoothReady) {
    if (bluetooth.state === "bluetooth-off") detail = "Turn on Bluetooth in system settings to connect wirelessly.";
    else if (["error", "denied", "unavailable"].includes(bluetooth.state)) detail = bluetooth.reason || "Check Bluetooth in system settings.";
    else if (!bluetooth.editorAvailable) detail = bluetooth.editorReason || "Bluetooth editing needs Linux, BlueZ and Python GObject.";
    else if (!device?.connected || bluetooth.state !== "on") detail = "For Bluetooth, wake your keyboard and connect it in system settings.";
    else if (device.studioBle) {
      detail = "Waiting for the keyboard’s Bluetooth Studio service…";
      status = "busy";
    }
    else detail = "This keyboard isn’t advertising ZMK Studio over Bluetooth.";
  }
  return {
    step: "keyboard", status, badge: reconnecting ? "Disconnected" : badge,
    title: reconnecting ? "Reconnect your keyboard" : "Connect your keyboard",
    detail, hint: usbHint,
  };
}

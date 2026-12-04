# DS4 Gamepad Configurator

**A plug-and-play web tool for the CH32V307 8000Hz PS4 gamepad** — remap buttons, record macros, calibrate sticks, switch up to 8kHz polling, and flash firmware right from Chrome or Edge without installing any desktop software.

`v0.2.0` · **Live App:** <https://p1nkdog.github.io/ds4-gamepad-configurator/> · **Firmware & Hardware:** [8khz-ds4-gamepad-ch32v307](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307)

English | [中文](./README.zh-CN.md)

---

## 1. Quick Start

> **Requirements**: Desktop **Chrome or Edge (89+)** and a **data-capable** USB Type-C cable.

### Button Flex Cable Compatibility

This mainboard must be paired with a compatible button flex cable:
- **Original PS4 flex cable**
- **Huaminglou (花明楼) V2.1 flex cable** / **V3SU flex cable**
- **Open-source flex cable**: [ProShock ps4 FPC Open-Source Flex Cable (OSHWHub)](https://oshwhub.com/helloworldztr/project_vedmiblb) by [helloworldztr](https://oshwhub.com/helloworldztr)

![Huaminglou DS4 FPC AIO V2.1 Flex Cable](docs/images/花明楼排线.png)

> **Note**: The author has **only tested the Huaminglou V2.1 flex cable**. Other flex cables have not been physically tested—please verify compatibility before use.

### Option A: My board already has firmware — I want to configure it

1. **Plug it in**: Connect the gamepad via USB (it enumerates as a standard DualShock 4 out of the box, no drivers needed).
2. **Open the web app & connect**: Visit <https://p1nkdog.github.io/ds4-gamepad-configurator/> in Chrome or Edge and click **Connect** in the top-right.
   - **Auto-switch**: Approve the gamepad prompt and the web app will automatically switch the board into config mode.
   - **Fallback**: If auto-switch does not respond, unplug the cable, **hold the `Share` button while plugging it back in**, and then click **Connect** to pick the serial port.
3. **Save changes**: Edits stay in memory until you click **Save** at the top.
   - If you changed the **Polling Rate** (e.g., to `8000 Hz`), click **Disconnect & Reboot** after saving for the new rate to take effect.

### Option B: Bare board / Firmware update

1. **Enter flashing mode**: Slide the **`BOOT0`** switch on the bottom of the board to **`1`**, then plug in the USB cable.
2. **One-time driver setup (Windows only)**: Download and open [Zadig](https://zadig.akeo.ie/) → `Options` → `List All Devices` → select USB ID **`4348 55E0`** and install **WinUSB**.
3. **Flash via browser**: Open the **Firmware Flash** page, click **Connect**, pick the WinChipHead device, select a firmware version (Online or Local `.bin/.hex/.elf`), and click **Flash**.
4. **Boot normally**: Unplug the cable, **slide `BOOT0` back to `0`**, and plug it back in to play.

---

## 2. What You Can Configure

| Tab / Page | Features |
|---|---|
| **Buttons** | **26-input dynamic remapping** (including 8 extended `BTN1–BTN8` inputs) supporting single, chorded, or disabled outputs, plus `0–50 ms` debounce tuning. |
| **Joystick** | Independent Left/Right stick deadzones, **4-axis software inversion** (handy for aftermarket TMR/Hall sticks), a **4-step calibration wizard**, and live waveform preview. |
| **Macro** | **8 independent macro slots** with live gamepad recording, manual step editing, trigger conditions, and `BLOCK_TRIGGER` to prevent native key conflicts. |
| **Board** | Manage **4 independent profiles** (custom names, JSON import/export, full-board backup), toggle **Blind Switch** (`Share + △/□/○/×` for 3s in-game), set **250Hz–8000Hz polling**, and toggle **JIT Late-Loading**. |
| **Firmware Flash** | One-click online firmware updates or local `.bin/.hex/.elf` flashing with erase and verify options. |

---

## 3. Quick Troubleshooting

- **Blank page when opening locally?** Do not double-click `index.html`; use the live URL or start a local HTTP server (see below).
- **Nothing happens on Connect?** Use **Chrome or Edge** and make sure your USB cable supports data transfer.
- **Gamepad works in games, but configurator won't connect?** Hold **`Share`** while plugging in the USB cable to enter CDC config mode manually.
- **Need hardware soldering help, 8kHz testing tools, or support?** Check the **Docs & Support** section in the sidebar ([FAQ](./docs/faq.en.md) and [Feedback](./docs/feedback.en.md)).

---

## 4. Local Hosting & Developers

Zero-build native ES Modules (no `package.json`, no bundler). Deployable on any HTTPS static host. To run locally:

```bash
python -m http.server 8080
# or
npx serve -l 8080
```

Then open `http://localhost:8080` in Chrome or Edge (`https://` or `localhost` is required for Web Serial / WebUSB).

- Architecture & protocols: [System Architecture](./docs/technical.en.md) · [MSP Protocol Guide](./docs/msp-protocol.en.md)
- License: [GPL-3.0-only](./LICENSE)
- Attribution: WCH ISP flashing adapted from [wchisp-web](https://github.com/P1nkDog/wchisp-web)

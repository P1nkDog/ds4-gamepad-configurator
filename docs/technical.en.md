# System Architecture (Firmware & Web Configurator)

> Version: v0.2.0 · Last Updated: 2026-12-04

This document describes the overall architecture of both the **CH32V307 8kHz DS4 Gamepad Firmware** and the **Browser-Based Web Configurator**, including core source modules, dual-mode USB routing, and Flash storage layout.

---

## 1. System Overview & Core Source Files

| Mode | USB Identity / Interface | Web Source Files | Firmware Source Files |
|---|---|---|---|
| **Gaming (HID)** | DS4 (`054C:09CC`, 480 Mbps USBHS) | [`js/cdc_switch.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/cdc_switch.js) (WebHID soft-switch) | [`firmware/App/main.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/App/main.c), [`Driver/ds4/ds4_driver.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/ds4/ds4_driver.c), [`Driver/gamepad/gamepad.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/gamepad/gamepad.c), [`Driver/usb/usb_jit.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_jit.c) |
| **Config (CDC)** | Virtual Serial (`0331:0001`, MSP v1) | [`js/serial.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/serial.js), [`js/msp.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/msp.js), [`js/pages/config.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/pages/config.js), [`js/profile_io.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/profile_io.js), [`js/tabs/`](https://github.com/P1nkDog/ds4-gamepad-configurator/tree/main/js/tabs) | [`firmware/Driver/cdc/cdc_driver.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/cdc/cdc_driver.c), [`Driver/msp/msp_handler.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/msp/msp_handler.c), [`Config/config.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Config/config.c) |
| **Flashing (ISP)** | WCH Bootloader (`4348:55E0`) | [`js/webusb.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/webusb.js), [`js/protocol.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/protocol.js), [`js/flasher.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/flasher.js), [`js/format.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/format.js), [`js/pages/flash.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/pages/flash.js) | Built-in chip Bootloader (`BOOT0 = 1`) |

---

## 2. Firmware Architecture

### 2.1 Directory Layout

Source directory: [`firmware/`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/tree/master/firmware)

```text
firmware/
├── App/main.c                  # Entry point: init & HID/CDC main loop
├── Bsp/                        # Board init (144 MHz SYSCLK, 72 MHz PCLK2)
├── Config/config.c             # Dual-layer A/B Flash storage engine (40 KB)
└── Driver/
    ├── usb/                    # usb_descriptors.c (HID/CDC routing), usb_jit.c (TIM4 late-loading)
    ├── input/                  # input.c (26-key debounce), input_adc_dma.c (dual ADC + DMA)
    ├── joystick/               # joystick.c (axis invert, deadzone, Q16 mapping, calibration)
    ├── gamepad/                # gamepad.c (26-input remapping, 8-slot macro engine, blind-switch)
    ├── ds4/                    # ds4_driver.c (64B DS4 report, Feature 0xF0 soft-switch)
    ├── cdc/ & msp/             # cdc_driver.c, msp_handler.c (19 MSP commands)
    └── stat/                   # lat_probe.c (latency probe), perf_stat.c (profiling)
```

### 2.2 Dual-Mode Loop & JIT Late-Loading

1. **Boot Mode Selection (`usb_desc_init()`)**: Samples `PB12` (Share) and `BKP->DATAR1/DATAR2` soft-switch flags to enter `USB_MODE_CDC` or `USB_MODE_HID`.
2. **Deterministic HID Loop**: Samples and builds reports only when `tud_mounted() && ds4_ready_to_send() && usb_jit_try_consume_due()` holds, eliminating software timer beat tearing. When enabled, [`usb_jit.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_jit.c) uses a TIM4 digital PLL to late-load reports just before the next USB token.
3. **CDC Config Loop**: Runs `cdc_process()` and `joystick_process()` to serve MSP v1 requests over TinyUSB CDC.

### 2.3 Dual-Layer A/B Flash Storage ([`Config/config.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Config/config.c))

Reserves **10 × 4 KB = 40 KB** (`0x08036000`–`0x0803FFFF`) as 5 power-safe ping-pong A/B sector pairs with CRC32 verification:
- **Global Hardware Layer (1 pair)**: Stick calibration (Group 1), polling rate (Group 3), global flags & active slot (Group 13).
- **4 Profile Slots (4 pairs, Profiles 0–3)**: Per-profile stick/debounce settings (Group 2), 26-input button map (Group 4), 8 macro slots (Groups 5–12), profile name (Group 14), and JIT toggle (Group 15).

---

## 3. Web Configurator Architecture

### 3.1 Zero-Build Native ES Modules

- **SPA Router ([`js/app.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/app.js))**: Manages `home`, `config`, `flash`, and `docs`. Entering `config` or `flash` disconnects active ports to prevent mode conflicts; entering `home` or `docs` preserves connections.
- **Bilingual & Theme ([`js/i18n/`](https://github.com/P1nkDog/ds4-gamepad-configurator/tree/main/js/i18n), [`js/components/sidebar.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/components/sidebar.js))**: Instant in-place re-rendering with `preserveState: true`, locked automatically during flashing, MSP writes, or macro recording.
- **Docs Center ([`js/pages/docs.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/pages/docs.js) + [`js/utils/markdown.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/utils/markdown.js))**: Driven by [`docs/manifest.json`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/docs/manifest.json) with top-bar category filtering, two-column reader + sticky TOC, image lightbox, and code copy.

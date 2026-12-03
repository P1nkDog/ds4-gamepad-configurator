# DS4 Gamepad Configurator - Technical Documentation

> Version: v0.1.0 · Last Updated: 2026-10-24
> This document describes the complete implementation of the web configurator, including architecture, protocols, data models, and known limitations.

---

## 1. Project Overview

DS4 Gamepad Configurator is a **purely browser-based** configuration tool for CH32V307VCT-based DS4 gamepads. It communicates with the device via the Web Serial / WebUSB APIs with zero backend dependencies and runs purely as a static site.

| Item | Description |
|---|---|
| Frontend | Native HTML / CSS / JavaScript (ES Modules, no framework) |
| Config Transport | Web Serial API + **MSP v1** protocol (Config page) |
| Firmware Flashing | WebUSB (unified entry) + **WCH ISP** protocol (Flash page) |
| Browser | Chrome / Edge 89+ (requires Web Serial / WebUSB, served over localhost or HTTPS) |
| Target Firmware | `CH32V307VCT_tinyusb_ds4_A` (TinyUSB-based PS4 gamepad) |

> ⚠️ **Prerequisites**: This project uses ES Modules and relies on Web Serial / WebUSB, both of which require a **secure context** (`http://localhost` or `HTTPS`). **Do not open `index.html` directly via double-click** (modules will be blocked by the browser and the page will remain blank).

---

## 2. Directory Structure

Source code is located at `ds4-gamepad-configurator/dsv4/`:

```
dsv4/
├── README.md                   # Project overview (English, shown by default on GitHub)
├── README.zh-CN.md             # Project overview (Simplified Chinese)
├── index.html                  # Entry: sidebar + theme switch + dialog + boot prompt
├── docs/
│   ├── technical.md            # Technical documentation (Chinese)
│   └── technical.en.md         # This document: architecture, protocols, maintenance guide
├── css/
│   └── style.css               # Global styles: theme variables, buttons, layout, pages
├── images/
│   ├── p1nkd.png               # P1NKD wordmark (~3.46:1, transparent, brand pink #F70069)
│   ├── favicon.ico             # Site icon (embedded 16/32/48/64, pink wordmark + transparent)
│   ├── favicon-32/48/192/512.png  # Site icon sizes (pink wordmark + transparent)
│   ├── apple-touch-icon.png    # iOS home screen icon (180×180, white bg + pink wordmark)
│   └── guide/                  # Flashing guide images (5-step Zadig driver screenshots)
├── firmware/                   # Online flashing firmware directory (page reads manifest.json)
│   ├── manifest.json           # Firmware manifest (manually maintained, includes size / sha256)
│   └── <tag>__<file>.bin       # Firmware binaries across versions
└── js/
    ├── app.js                  # Main entry: page routing, initialization, boot prompt handling
    ├── msp.js                  # MSP v1 codec + request queue (Config page)
    ├── serial.js               # WebSerial wrapper (Config page, MSP transport)
    ├── protocol.js             # WCH ISP command codec (Flash page)
    ├── transport.js            # Common transport helpers (transfer/assertOk)
    ├── webusb.js               # WebUSB transport (with automatic endpoint detection)
    ├── device.js               # Chip database (CH32V307, etc.)
    ├── format.js               # Firmware format parser (.bin/.hex/.elf)
    ├── flasher.js              # Flasher core (WchIspFlasher)
    ├── pages/
    │   ├── home.js             # Welcome page
    │   ├── config.js           # Config page (connect, MSP read/write, tabs, save)
    │   ├── flash.js            # Firmware flash page
    │   └── docs.js             # Docs & Support page
    ├── tabs/
    │   ├── buttons.js          # Buttons tab
    │   ├── button_map.js       # Button mapping table
    │   ├── joystick.js         # Joystick tab (deadzone / center calibration)
    │   └── trigger.js          # Trigger & advanced tab
    └── components/
        ├── sidebar.js          # Sidebar navigation + theme management
        ├── tabs.js             # Tab bar component
        └── dialog.js           # Dialog component (confirm/message)
```

Related documents (see [English README](../README.md)):
- `docs/requirements.md` — Requirements specification (UI layout, page design, protocol notes)
- `docs/ui-components.md` — UI component library (color variables, buttons, radio, theme switch)

> The two documents above reside in the **parent project directory** `ds4-gamepad-configurator/docs/`, outside this static site directory;
> `dsv4/docs/` contains `technical.md` and `technical.en.md`.

---

## 3. Web Architecture

### 3.1 SPA Page Routing

`app.js` defines 4 pages (Welcome / Config / Flash / Docs & Support). Clicking a sidebar navigation item switches pages via `navigateTo(pageId)` without full-page reload.

**Disconnect-on-navigation rules** (per requirements):
- Entering **Config / Flash** → automatically disconnects all active connections (the two features require different device boot modes)
- Entering **Welcome / Docs** → does not affect existing connections

### 3.2 Theme System

- Light/Dark CSS variable sets (toggled via `[data-theme="dark"]`)
- Follows system preference (`prefers-color-scheme`) by default; manual selection is persisted in `localStorage`
- Accent color: pink `#ff6b9d` (`--accent`)

### 3.3 Fixed Top/Bottom Bars Inside Pages

Both Config and Flash pages use a **vertical flex layout**: the top tab bar and bottom status bar are pinned (`flex-shrink: 0`), while the middle content region scrolls (`flex: 1; overflow-y: auto`)—mouse wheel scrolling only moves the content area.

### 3.4 Button System

| Class | Appearance | Usage |
|---|---|---|
| `.btn-primary` | Solid pink with shadow (pink fill + dark pink/black shadow, depresses on press) | Save, OK, Flash, Reboot |
| `.btn` | Cartoon solid style (pink fill + dark border + 3D shadow) | General action buttons |
| `.btn-connect` | Solid pink pill | Top-right [Connect] |
| `.btn-disconnect` | Red outline (transparent fill + red border, fills red on hover) | Top-right [Disconnect] |

### 3.5 Dialog Component

`dialog.js` exposes two APIs: `showConfirm` (OK / Cancel) and `showMessage` (alert). The overlay must be paired with the CSS `[hidden]` rule to hide properly (see §9 Known Issues).

---

## 4. MSP v1 Protocol (Config Page)

Aligned with the predecessor configurator (`ds4_configurator`) and firmware `Driver/msp/msp_handler.c`.

### 4.1 Frame Format

```
Request:  $ M < [size] [cmd] [data...] [crc]
Response: $ M > [size] [cmd] [data...] [crc]
Error:    $ M ! [size] [cmd] [status] [crc]
```

- `crc` = `size ^ cmd ^ data[0] ^ data[1] ^ ...` (XOR checksum)
- `size` is 1 byte (max payload 254 bytes)

### 4.2 Command Codes

| Code | Name | Description |
|---|---|---|
| 0x01 | API_VERSION | Returns API major/minor version |
| 0x02 | FC_VARIANT | Returns device variant string (`DS4P`) |
| 0x03 | FC_VERSION | Returns 3-byte firmware version |
| 0x04 | REBOOT | Reboots device (payload requires magic byte `0x52`) |
| 0x10 | CONFIG_GET | Reads config group, returns `[id, version, data...]` |
| 0x11 | CONFIG_SET | Writes config group, request `[id, data...]` (`len-1` must equal group size) |
| 0x12 | CONFIG_SAVE | Saves all dirty config groups to Flash, returns `[status]` |
| 0x13 | CONFIG_RESET | Resets a config group to defaults |
| 0x14 | CONFIG_STATUS | Lists config groups, returns `[count, {id, size_lo, size_hi}...]` |

### 4.3 Config Group Data Model (Aligned with Firmware `Config/config.h`)

| Group ID | Name | Size | Structure |
|---|---|---|---|
| 1 | joystick_calib | 24 bytes | `calib[4]`, each `{min:u16, center:u16, max:u16}`; order LX/LY/RX/RY |
| 2 | gamepad_settings | 2 bytes | `deadzone:u16` (shared by left/right sticks, single field) |
| 3 | polling_rate | 1 byte | `level:u8` (0=250Hz…5=8000Hz) |

**Calibration byte layout** (Group 1):

| Offset | Meaning |
|---|---|
| 0-5 | LX {min, center, max} |
| 6-11 | LY {min, center, max} |
| 12-17 | RX {min, center, max} |
| 18-23 | RY {min, center, max} |

Firmware defaults: min=0, center=2048, max=4095; deadzone=3; polling_rate=1000Hz (level=2).

### 4.4 Config Page Read/Write Flow

1. **Connect**: `navigator.serial.requestPort()` → `open(115200)` → read device info (API/variant/version) + all config groups
2. **No-response detection**: If `API_VERSION` times out, prompt "Please confirm the device is in Config (CDC) mode"
3. **Modify**: Control changes only update the in-memory model + mark `dirty` (status bar shows "Unsaved changes")
4. **Save**: `saveAll()` sends `CONFIG_SET` only for modified groups, followed by `CONFIG_SAVE`
5. **Reboot**: Mainboard tab [Reboot] sends `REBOOT [0x52]`

> Polling rate changes **require a device reboot to take effect** (firmware reads the polling interval once at boot).

---

## 5. WCH ISP Protocol (Flash Page)

Based on open-source `wchisp-web` (full port of `WchIspFlasher`).

### 5.1 Transport Layer

| Mode | Description |
|---|---|
| **WebUSB** (default) | VID `0x4348`/`0x1a86`, PID `0x55e0`; EP OUT `0x02`, EP IN `0x82`; automatic endpoint detection |
| **Web Serial (CDC)** | Raw command wrapper frame: request `[0x57][0xAB][cmd...][checksum]`, response `[0x55][0xAA][...][checksum]` |

### 5.2 Command Codes

| Code | Name | Description |
|---|---|---|
| 0xA1 | IDENTIFY | Identifies chip (returns chipId/deviceType) |
| 0xA2 | ISP_END | Ends ISP session (resets chip) |
| 0xA3 | ISP_KEY | Establishes encrypted channel (checksum verification) |
| 0xA4 | ERASE | Erases Flash |
| 0xA5 | PROGRAM | Programs data (XOR encrypted) |
| 0xA6 | VERIFY | Verifies data |
| 0xA7 | READ_CONFIG | Reads configuration registers |
| 0xA8 | WRITE_CONFIG | Writes configuration registers |

### 5.3 XOR Encryption

- 8-byte key: `sum = checksum8(chipUID)`, `key = [sum×8]`, `key[7] += chipId`
- During program/verify, each 56-byte chunk is XORed cyclically with the key

### 5.4 Flashing Flow

```
Identify Chip → Read Config → (Unprotect) → Erase → ISP Key → Program (56B chunks) → ISP Key → Verify (56B chunks) → Reset
```

- Erase sector count = `max(minEraseSectorNumber(chip), ceil(firmwareSize / 1024))`
- Supported firmware formats: `.bin` (raw), `.hex` (Intel HEX), `.elf` (32/64-bit parser)
- Only firmware images with base address `0x0` are supported

---

## 6. Firmware Config System (Background)

Configuration is stored in dual Flash sectors (A: `0x08046000`, B: `0x08047000`, 4 KB each) using TLV records + CRC16 checksums.

### 6.1 Fixed Dual-Sector Bug

**Issue**: The original `config_save()` wrote to the "inactive sector" (alternating A↔B), while `active_sector` lived in RAM and was lost on reboot; meanwhile `config_init()` **always preferred A whenever A was valid**. Once both A and B were valid, a single save landed in B, but rebooting still loaded stale data from A—requiring two consecutive saves to take effect.

**Fix** (`Config/config.c` `config_save()`): **Always write B → verify B → write A → verify A**, keeping `active_sector` fixed at A. `config_init()` remains unchanged (A primary, B fallback).

- Reads always use A, so A always holds the latest committed data
- Power loss while writing A → A may be corrupt → boot falls back to B (new data preserved)
- Trade-off: each save writes two sectors (double wear, negligible for low-frequency config writes)

### 6.2 Mode Switching (Boot Buttons)

| Mode | Boot Method | Purpose |
|---|---|---|
| CDC (Config) | Hold **Select** on the mainboard while plugging in USB | Config page MSP communication |
| HID (Gamepad) | Plug in USB normally | Gaming mode |
| RAM Bootloader | Hold **PS** while plugging in USB + install WinUSB via Zadig | Flash page |

---

## 7. UI Design System

### 7.1 Color Variables

```css
:root {           /* Light */
  --bg-primary: #f5f5f7;  --bg-secondary: #ffffff;
  --text-primary: #1d1d1f; --text-secondary: #6e6e73;
  --accent: #ff6b9d; --border: #d2d2d7;
}
[data-theme="dark"] {
  --bg-primary: #1c1c1e;  --bg-secondary: #2c2c2e;
  --text-primary: #f5f5f7; --text-secondary: #98989d;
  --accent: #ff6b9d; --border: #38383a;
}
```

### 7.2 Layout

- Fixed left sidebar (200px): Logo + Navigation + Bottom theme & language controls
- Right content area: Fixed top/bottom bars within page, scrollable middle area
- Mobile (`≤760px`): sidebar collapses into a top bar

### 7.3 Theme Switch

Uses the original sun/moon toggle from `ui-components.md` (yellow sun on blue → white moon on black). Note: the original `animation: rotate-center` references an **undefined `@keyframes rotate-center`**, so the moon slides without rotating—this behavior is preserved as-is.

---

## 8. Core Interaction Flows

### 8.1 Config Page

```
Connect (CDC mode) → Read device info + all config groups → Edit sticks / polling rate (in-memory + dirty)
→ Bottom bar [Save] (write dirty groups + CONFIG_SAVE) → [Reboot] if polling rate changed
```

### 8.2 Flash Page

```
Click [Connect] (always uses WebUSB, browser picker for WinChipHead device) → Connect & identify chip
├─ Local Flash: select firmware file (.bin/.hex/.elf)
└─ Online Flash: read site firmware/manifest.json → pick version → fetch same-origin firmware file
→ Check Erase/Verify/Reset/Unprotect → [Flash] → Progress bar + logs → Auto-disconnect on completion
```

**Online flashing: single source = site `firmware/`**

| Purpose | Endpoint | Notes |
|---|---|---|
| Firmware Manifest | `./firmware/manifest.json` | Same-origin, no CORS |
| Firmware Binary | `./firmware/<file>?v=<tag>` | Same-origin; verified against manifest `sha256` (mismatch rejects flashing) |

The page only reads the site's own `firmware/` directory and **does not access GitHub**. Firmware binaries must be placed in `firmware/` manually and registered in `manifest.json` (the browser cannot auto-sync because release assets lack CORS headers and static sites cannot write to server directories).

- Clicking "Refresh" only re-reads `manifest.json` (`cache: 'no-store'`); it does not scan disk.
- When the manifest is empty, the UI displays an empty hint and logs a `console.warn` for maintainers.
- Selecting a local file renders a firmware card matching the online list (version / BIN-HEX-ELF badge / modified date · filename · size).

**`firmware/manifest.json` structure**

```json
{
  "updated": "2026-10-23T22:00:00+08:00",
  "repo": "P1nkDog/8khz-ds4-gamepad-ch32v307",
  "firmwares": [
    {
      "tag": "v1.0.1",
      "name": "DS4 Gamepad Firmware v1.0.1",
      "file": "v1.0.1__ds4_gamepad.bin",
      "size": 131072,
      "sha256": "3f2a…",
      "date": "2026-10-23",
      "notes": "8kHz polling rate",
      "prerelease": false
    }
  ]
}
```

- Array order = display order; the first item receives the "Latest" badge.
- `file` is the filename under `firmware/` (version tag is read from `tag`, not parsed from filename).
- `.bin` is recommended: raw binaries lack internal checksums, so `sha256` acts as a safeguard and mismatches reject flashing.
- `size` is the byte size of the file itself, used only for display and progress estimation.
- When adding `.hex`: keep `sha256` empty—`.hex` is text and already has per-line checksums, while git CRLF/LF normalization changes byte size.
- Insert new releases at the **head** of the array and update top-level `updated`.

**Steps to add a new release**

```bash
# 1. Convert hex to bin (objcopy does not support non-ASCII paths; use relative paths)
objcopy -I ihex -O binary build/xxx.hex firmware/xxx.bin

# 2. Compute size and hash (sha256sum in Git Bash; or certutil -hashfile firmware/xxx.bin SHA256 in CMD)
stat -c %s firmware/xxx.bin
sha256sum firmware/xxx.bin

# 3. Edit firmware/manifest.json and prepend the entry to firmwares
#    (tag / file / sha256 / date required; size recommended; name/notes optional)

# 4. Upload the entire firmware/ directory when deploying
```
- Firmware naming `<tag>__<asset>`; all `.bin/.hex/.elf` files in the directory are listed in the manifest.
- GitHub API anonymous rate limit is 60 req/hr/IP; results are cached in memory until manually refreshed.

---

## 9. Known Limitations & Notes

1. **Must be served via local/HTTPS server**: ES Modules + Web Serial/WebUSB require `localhost` or `HTTPS`; opening `file://` directly produces a blank page. Use `python -m http.server 8080` or `npx serve`.
2. **Mode matching**: Config requires CDC mode (hold mode key on power-up, see `Driver/usb/usb_descriptors.c`); flashing requires Bootloader mode (`BOOT1 = 1` + WinUSB driver via Zadig).
3. **Polling rate requires reboot**: Save and reboot the device after changing polling rate.
4. **Placeholder/read-only sections**: Certain advanced features depend on firmware support.
5. **Single stick deadzone field**: Firmware stores one `deadzone`; the UI links X/Y sliders to it.
6. **Dialog overlay**: `.dialog-overlay` requires `.dialog-overlay[hidden]{display:none}` or it will block all page clicks.
7. **Unified save in status bar**: Tab controls only edit in-memory state; [Save] is the sole Flash write entry.

---

## 10. Startup & Deployment

```bash
# Requires Python 3 or Node.js locally
# Python
cd dsv4 && python -m http.server 8080     # use python3 on macOS / Linux
# Node
cd dsv4 && npx serve -l 8080
```

Open `http://localhost:8080` in Chrome or Edge.

---

## 11. References

| Source | Purpose |
|---|---|
| Predecessor configurator (`ds4_configurator`) | MSP protocol client, WebSerial wrapper |
| Open-source `wchisp-web` | WCH ISP flashing library (protocol / transport / flasher) |
| Companion firmware `CH32V307VCT_tinyusb_ds4_A` | Firmware source, MSP server, config system |
| `docs/requirements.md` | Requirements specification |
| `docs/ui-components.md` | UI component library |

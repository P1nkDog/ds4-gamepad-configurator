# MSP Protocol & CDC Configuration Guide

> Version: v0.2.0 · Last Updated: 2026-12-04

This guide documents the **MSP v1 (MultiWii Serial Protocol v1)** implementation used by the CH32V307 8kHz DS4 gamepad, how the web configurator and firmware implement MSP over USB CDC, how to enter CDC configuration mode on a bare mainboard, and how to inspect or modify configuration using third-party serial tools.

---

## 1. Core Source Files

| Side | File | Responsibility |
|---|---|---|
| **Web** | [`js/msp.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/msp.js) | MSP v1 frame codec, `MspProtocol` byte-by-byte parser, and FIFO request queue |
| **Web** | [`js/serial.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/serial.js) | Web Serial API wrapper (115200 baud, stream reader/writer, disconnect hooks) |
| **Web** | [`js/cdc_switch.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/cdc_switch.js) | WebHID Feature Report `0xF0` soft-switch into CDC mode without replugging |
| **Web** | [`js/pages/config.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/pages/config.js) | Config page MSP orchestration, polling, and config group serialization |
| **Firmware** | [`firmware/Driver/msp/msp_protocol.h`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/msp/msp_protocol.h) | MSP frame constants, 19 command codes, status codes, and version macros |
| **Firmware** | [`firmware/Driver/msp/msp_handler.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/msp/msp_handler.c) | MSP state machine, 50 ms partial-frame timeout, command dispatch, and replies |
| **Firmware** | [`firmware/Driver/cdc/cdc_driver.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/cdc/cdc_driver.c) | TinyUSB CDC polling reader feeding bytes into `msp_process_byte()` |
| **Firmware** | [`firmware/Driver/usb/usb_descriptors.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_descriptors.c) | USB HID / CDC descriptor routing, `PB12` boot sampling, and BKP soft-switch flags |
| **Firmware** | [`firmware/App/main.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/App/main.c) | Main loop branching between `USB_MODE_HID` and `USB_MODE_CDC` |

---

## 2. MSP v1 Protocol & API

### 2.1 Frame Format

```text
Request (Host -> Board): '$' 'M' '<' <size:1> <cmd:1> <payload:size> <crc:1>
Reply   (Board -> Host): '$' 'M' '>' <size:1> <cmd:1> <payload:size> <crc:1>
```

- **Sync header**: `$M<` (`0x24 0x4D 0x3C`) for requests; `$M>` (`0x24 0x4D 0x3E`) for replies.
- **`size`**: Payload byte length (`0–254`); max frame size is `260` bytes.
- **`crc`**: XOR of `size`, `cmd`, and every byte in `payload`.
- **Error replies**: Firmware error replies also use the `>` direction byte with the status code in `payload[0]`; [`msp.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/msp.js) accepts both `!` and `>` and checks the status byte.
- **Partial-frame timeout**: `msp_poll()` resets any non-idle parser state if no new byte arrives within **50 ms**.

### 2.2 Status Codes (`MSP_STATUS`)

| Value | Constant | Meaning |
|---|---|---|
| `0` | `MSP_STATUS_OK` | Success |
| `1` | `MSP_STATUS_ERROR` | Generic error / unknown command / invalid state |
| `2` | `MSP_STATUS_INVALID_ID` | Invalid config group ID |
| `3` | `MSP_STATUS_INVALID_DATA` | Invalid payload length or out-of-range value |
| `4` | `MSP_STATUS_FLASH_ERROR` | Flash write error |

### 2.3 MSP API Commands (19 Total)

| Code | Command | Request Payload | Reply Payload | Description |
|---|---|---|---|---|
| `0x01` | `MSP_CMD_API_VERSION` | None | `[major, minor]` | Returns `[0, 2]` (API v0.2) |
| `0x02` | `MSP_CMD_FC_VARIANT` | None | ASCII string | Returns `"P1NKD-DS4"` |
| `0x03` | `MSP_CMD_FC_VERSION` | None | `[major, minor, patch]` | Returns `[0, 2, 0]` (Firmware v0.2.0) |
| `0x04` | `MSP_CMD_REBOOT` | `[0x52]` (`'R'`) | `[status]` | Drains CDC TX and resets back to HID mode |
| `0x10` | `MSP_CMD_CONFIG_GET` | `[id]` | `[id, version, data...]` | Reads a config group from RAM |
| `0x11` | `MSP_CMD_CONFIG_SET` | `[id, data...]` | `[id, status]` | Writes a config group to RAM (not yet saved) |
| `0x12` | `MSP_CMD_CONFIG_SAVE` | None | `[status]` | Commits all dirty config groups to Flash |
| `0x13` | `MSP_CMD_CONFIG_RESET` | `[id]` | `[id, status]` | Resets a config group to defaults in RAM |
| `0x14` | `MSP_CMD_CONFIG_STATUS` | None | `[count, {id, size_lo, size_hi}...]` | Lists all registered config groups and sizes |
| `0x15` | `MSP_CMD_JOYSTICK_RAW` | None | `[4, raw[4], mapped[4]]` | Raw & mapped 4-axis values (`u16` LE, 17 B) |
| `0x16` | `MSP_CMD_CALIB_START` | None | `[status]` | Starts stick calibration and snapshots backup |
| `0x17` | `MSP_CMD_CALIB_SAMPLE` | None | `[status]` | Samples stick center position |
| `0x18` | `MSP_CMD_CALIB_TRACK` | None | `[status]` | Starts tracking min/max axis extremes |
| `0x19` | `MSP_CMD_CALIB_END` | None | `[status]` | Validates travel span and finishes calibration |
| `0x1A` | `MSP_CMD_CALIB_CANCEL` | None | `[status]` | Cancels calibration and restores snapshot |
| `0x1B` | `MSP_CMD_INPUT_SNAPSHOT` | None | 16 B LE snapshot | `[buttons:u32][lx,ly,rx,ry:u16][micros:u32]` |
| `0x1C` | `MSP_CMD_PROFILE_GET` | None | 131 B | `[active:1][count:1][shortcut:1][4×32B names]` |
| `0x1D` | `MSP_CMD_PROFILE_SWITCH` | `[idx]` (`0..3`) | `[active, status]` | Switches the active profile slot |
| `0x1E` | `MSP_CMD_JIT_DIAG` | None | 28 B LE diag | JIT PLL lock and drop/stall counter snapshot |

---

## 3. Web Implementation

1. **Serial Transport ([`js/serial.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/serial.js))**: Opens the CDC port via `navigator.serial.requestPort()` at `115200` baud and runs an async `readLoop()` feeding incoming bytes to `MspProtocol`.
2. **Codec & Queue ([`js/msp.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/msp.js))**: `buildFrame(cmd, data)` computes `size` and XOR `crc`. `sendRequest()` enqueues `{ cmd, resolve, reject, timer }`, and `processByte()` resolves matching replies with timeout protection.
3. **One-Click Soft Switch ([`js/cdc_switch.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/cdc_switch.js))**: When the gamepad is in DS4 HID mode, the web app opens the second HID collection (`VID 0x054C / PID 0x09CC / Usage Page 0xFFF0 / Usage 0x40`) via WebHID and sends Feature Report `0xF0` starting with `"P1NKCDC!"` to trigger a soft reboot into CDC mode.

---

## 4. Firmware CDC Implementation & Bare-Board Mode Entry

### 4.1 Firmware CDC Architecture

- **Descriptor Routing ([`firmware/Driver/usb/usb_descriptors.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_descriptors.c))**: `usb_desc_init()` determines `current_mode` (`USB_MODE_HID` or `USB_MODE_CDC`). TinyUSB descriptor callbacks return either the DS4 HID descriptors or CDC descriptors (`0331:0001`, `"DS4 Configurator"`).
- **Main Loop ([`firmware/App/main.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/App/main.c))**: Calls `tud_task()` continuously; in `USB_MODE_CDC`, it runs `cdc_process()` and `joystick_process()`.
- **Byte Feeding ([`firmware/Driver/cdc/cdc_driver.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/cdc/cdc_driver.c))**: `cdc_process()` calls `msp_poll()` for 50 ms timeout recovery, then reads available bytes via `tud_cdc_available()` / `tud_cdc_read()` into `msp_process_byte()`.

### 4.2 Entering CDC Mode on a Bare Mainboard

1. Unplug the USB cable completely.
2. Locate the **Share / SW2** button on the board (connected to MCU pin **`PB12`**, internal pull-up, active-low).
3. **Hold Share** (or short the `PB12` test pad to `GND`) while plugging in the USB cable, then release.
4. `usb_desc_init()` samples `PB12` low after a 10 ms stabilization delay and boots into `USB_MODE_CDC`, enumerating a standard USB serial COM port.

---

## 5. Connecting with Third-Party Serial Tools

Any serial terminal supporting **Hex send/receive** (e.g., SSCOM, CuteCom) or a Python script can communicate with the board at `115200 8N1`.

### 5.1 Hex Frame Examples

- **Query API Version (`0x01`)**: Send `24 4D 3C 00 01 01` → Expect `24 4D 3E 02 01 00 02 00` (`[0, 2]`)
- **Query Variant (`0x02`)**: Send `24 4D 3C 00 02 02` → Expect ASCII `"P1NKD-DS4"`
- **Query Firmware Version (`0x03`)**: Send `24 4D 3C 00 03 03` → Expect `24 4D 3E 03 03 00 02 00 02` (`[0, 2, 0]`)
- **Read Polling Rate Group (`0x10`, ID `3`)**: Send `24 4D 3C 01 10 03 12`
- **Set 8000 Hz (`level=5`), Save & Reboot**:
  1. Set Group `3` to `5`: `24 4D 3C 02 11 03 05 15`
  2. Save to Flash (`0x12`): `24 4D 3C 00 12 12`
  3. Reboot to HID (`0x04` + `'R'`): `24 4D 3C 01 04 52 57`

### 5.2 Python `pyserial` Example

```python
import serial

def msp_frame(cmd: int, payload: bytes = b"") -> bytes:
    size = len(payload)
    crc = size ^ cmd
    for b in payload:
        crc ^= b
    return b"$M<" + bytes([size, cmd]) + payload + bytes([crc])

with serial.Serial("COM12", 115200, timeout=0.5) as ser:
    ser.write(msp_frame(0x03))  # Read firmware version
    print(ser.read(32).hex(" "))
```

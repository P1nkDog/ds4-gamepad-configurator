# Hardware Pinout Guide (v0.2.0)

> Version: v0.2.0 · Last Updated: 2026-12-04

This document provides the complete pinout reference for the **v0.2.0 PCB**, including **all 26 button-to-MCU pin mappings**, **4-axis joystick ADC mappings**, **gold-finger contact definitions**, **FPC connector pinouts**, and debug/boot control pins.

---

## 1. Core Source Files

| Side | File | Responsibility |
|---|---|---|
| **Firmware** | [`firmware/Driver/input/input.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/input/input.c) / [`input.h`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/input/input.h) | 26-input GPIO pull-up/down setup, JTAG disable (keeping SWD), and button scanning |
| **Firmware** | [`firmware/Driver/input/input_adc_dma.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/input/input_adc_dma.c) | Dual ADC1+ADC2 regular simultaneous sampling (4.33 μs) and DMA1 channel mapping |
| **Firmware** | [`firmware/Driver/joystick/joystick.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/joystick/joystick.c) | Stick axis inversion (LX/RX), calibration, and Q16 full-scale mapping |
| **Firmware** | [`firmware/Driver/usb/usb_descriptors.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_descriptors.c) | `PB12` boot mode sampling (low = CDC mode, high = HID mode) |
| **Firmware** | [`firmware/Bsp/board.h`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Bsp/board.h) / [`board_init.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Bsp/board_init.c) | Board-level initialization (no user LED on v0.2.0) |
| **Firmware** | [`firmware/Debug/debug.h`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Debug/debug.h) | Debug UART `USART2_TX = PA2` (115200 8N1) |
| **Web** | [`js/tabs/button_map.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/tabs/button_map.js) | 26 physical input names, defaults, and verified v0.2.0 pin annotations |

---

## 2. Button-to-MCU Pin Mapping (26 Inputs)

> **Electrical Note**: Except **`L1` (`PE7`)** and **`R1` (`PB10`)**, which use **internal pull-down (`IPD`, active-high)**, all other buttons use **internal pull-up (`IPU`, active-low)**.

### 2.1 Standard DS4 Buttons (18 Inputs)

| DS4 Function | Net Name | MCU Pin | GPIO Mode | Active Level | Notes |
|---|---|---|---|---|---|
| D-Pad Up | `UP` | **`PE9`** | Pull-up `IPU` | Low | D-Pad |
| D-Pad Down | `DOWN` | **`PE11`** | Pull-up `IPU` | Low | D-Pad |
| D-Pad Left | `LEFT` | **`PE10`** | Pull-up `IPU` | Low | D-Pad |
| D-Pad Right | `RIGHT` | **`PE8`** | Pull-up `IPU` | Low | D-Pad |
| △ Triangle (North) | `Y` | **`PE15`** | Pull-up `IPU` | Low | Face button |
| ○ Circle (East) | `B` | **`PE14`** | Pull-up `IPU` | Low | Face button |
| × Cross (South) | `A` | **`PE13`** | Pull-up `IPU` | Low | Face button |
| □ Square (West) | `X` | **`PB11`** | Pull-up `IPU` | Low | Face button |
| **L1** | `L1` | **`PE7`** | **Pull-down `IPD`** | **High** | No external pull-down resistor |
| **R1** | `R1` | **`PB10`** | **Pull-down `IPD`** | **High** | No external pull-down resistor |
| L2 (Digital) | `L2` | **`PB0`** | Pull-up `IPU` | Low | Digital trigger (`ADC_Channel_8` reserved) |
| R2 (Digital) | `R2` | **`PB1`** | Pull-up `IPU` | Low | Digital trigger (`ADC_Channel_9` reserved) |
| L3 (Left Stick Click) | `JS2 S3/S4` | **`PA7`** | Pull-up `IPU` | Low | Left stick push switch |
| R3 (Right Stick Click) | `JS1 S3/S4` | **`PE1`** | Pull-up `IPU` | Low | Right stick push switch |
| PS / Home | `PS` | **`PE12`** | Pull-up `IPU` | Low | System button |
| Share / Select | `SW2` | **`PB12`** | Pull-up `IPU` | Low | Also sampled at boot for CDC mode |
| Options / Start | `SW4` | **`PB14`** | Pull-up `IPU` | Low | System button |
| Touchpad Click | `SW3` | **`PB13`** | Pull-up `IPU` | Low | Touchpad switch |

### 2.2 Extended Buttons (8 Inputs, Disabled by Default)

| Input | MCU Pin | GPIO Mode | Active Level | Notes |
|---|---|---|---|---|
| `BTN1` | **`PD1`** | Pull-up `IPU` | Low | Disabled by default (`mask = 0`), remappable / macro-capable |
| `BTN2` | **`PD2`** | Pull-up `IPU` | Low | Same as above |
| `BTN3` | **`PD3`** | Pull-up `IPU` | Low | Same as above |
| `BTN4` | **`PD4`** | Pull-up `IPU` | Low | Same as above |
| `BTN5` | **`PD5`** | Pull-up `IPU` | Low | Same as above (also `D0` probe in latency test mode) |
| `BTN6` | **`PD6`** | Pull-up `IPU` | Low | Same as above (also `D1` probe in latency test mode) |
| `BTN7` | **`PD7`** | Pull-up `IPU` | Low | Same as above (also `D2` probe in latency test mode) |
| `BTN8` | **`PB3`** | Pull-up `IPU` | Low | Released from `JTDO` (also `D3` ACK probe in latency test mode) |

---

## 3. Joystick-to-ADC Pin Mapping (4 Axes)

Sticks are sampled using **ADC1 (master) + ADC2 (slave) regular simultaneous mode** (2 ranks in **4.33 μs**), transferred via `DMA1_Channel1`.

| Logical Axis | MCU Pin | ADC & Channel | DMA Rank | Firmware Polarity |
|---|---|---|---|---|
| **Left Stick X (LX)** | **`PC4`** | `ADC1` / `ADC_Channel_14` | Rank 1 (low 16-bit) | **Inverted** (`4095 - raw`) |
| **Left Stick Y (LY)** | **`PC5`** | `ADC1` / `ADC_Channel_15` | Rank 2 (low 16-bit) | Direct |
| **Right Stick X (RX)** | **`PA6`** | `ADC2` / `ADC_Channel_6` | Rank 1 (high 16-bit) | **Inverted** (`4095 - raw`) |
| **Right Stick Y (RY)** | **`PA5`** | `ADC2` / `ADC_Channel_5` | Rank 2 (high 16-bit) | Direct |

> Tip: If an aftermarket TMR/Hall stick has an inverted axis, enable **Invert Axis** on the "Joystick" tab in the web configurator without rewiring.

---

## 4. Board Overview & Gold-Finger Contact Definitions

### 4.1 Mainboard Front & Back Photos

- **Front Side** (gold-finger contacts, `DS5` stick footprints, bottom `BOOT0` switch):

![Mainboard Front](images/主板正面.png)

- **Back Side** (`CH32V307VCT6` MCU, left `BTN1–BTN8` & `FPC2`, top-right `FPC1` & `RST`, right SWD & `BOOT1`):

![Mainboard Back](images/主板背面.png)

### 4.2 Front Gold-Finger Contacts (19 Pins, Conductive Rubber Pad)

- **Gold-Finger Photo**:

![Front Gold-Finger Contacts Photo](images/正面触点.png)

- **EasyEDA Layout Screenshot**:

![Front Gold-Finger Contacts EasyEDA](images/正面触点eda截图.png)

**Top Row (Left to Right, Pin 10 → Pin 1)**:

| Pin | Silkscreen | Net Name | MCU Pin | Notes |
|---|---|---|---|---|
| **10** | `G` | `GND` | Ground | Common ground |
| **9** | `V` | `VCC+3.3V` | 3.3V | Active-high supply for `L1` / `R1` |
| **8** | `→` | `RIGHT` | `PE8` | D-Pad Right (IPU, active-low) |
| **7** | `←` | `LEFT` | `PE10` | D-Pad Left (IPU, active-low) |
| **6** | `G` | `GND` | Ground | Common ground |
| **5** | `×` | `CROSS` | `PE13` | Cross (IPU, active-low) |
| **4** | `▲` | `TRIANGLE` | `PE15` | Triangle (IPU, active-low) |
| **3** | `R1` | `R1` | `PB10` | R1 (**IPD, active-high**, triggered via `V`) |
| **2** | `R2` | `R2` | `PB1` | R2 digital trigger (IPU, active-low) |
| **1** | `G` | `GND` | Ground | Common ground |

**Bottom Row (Left to Right, Pin 11 → Pin 19)**:

| Pin | Silkscreen | Net Name | MCU Pin | Notes |
|---|---|---|---|---|
| **11** | `L1` | `L1` | `PE7` | L1 (**IPD, active-high**, triggered via `V`) |
| **12** | `L2` | `L2` | `PB0` | L2 digital trigger (IPU, active-low) |
| **13** | `↑` | `UP` | `PE9` | D-Pad Up (IPU, active-low) |
| **14** | `↓` | `DOWN` | `PE11` | D-Pad Down (IPU, active-low) |
| **15** | `PS` | `PS` | `PE12` | PS / Home (IPU, active-low) |
| **16** | `●` | `CIRCLE` | `PE14` | Circle (IPU, active-low) |
| **17** | `G` | `GND` | Ground | Common ground |
| **18** | `V` | `VCC+3.3V` | 3.3V | Active-high supply for `L1` / `R1` |
| **19** | `■` | `SQUARE` | `PB11` | Square (IPU, active-low) |

---

## 5. Back FPC1 Connector Pinout (16 Pins)

`FPC1` is located at the top-right of the back side and shares the same MCU GPIO nets in parallel with the front gold-finger contacts.

- **Back FPC1 Connector Photo**:

![Back FPC1 Connector Photo](images/背面fpc座子引脚.png)

- **EasyEDA FPC1 Screenshot**:

![Back FPC1 Connector EasyEDA](images/背面fpc座子引脚eda截图.png)

**Pin Order (Left to Right, Pin 16 → Pin 1)**:

| Pin | Test Pad Silkscreen | Net Name | MCU Pin | GPIO Mode / Active Level |
|---|---|---|---|---|
| **16** | `■` | `SQUARE` | `PB11` | Pull-up `IPU` / Low |
| **15** | `R2` | `R2` | `PB1` | Pull-up `IPU` / Low |
| **14** | `V` | `VCC+3.3V` | 3.3V | High supply for `L1` / `R1` |
| **13** | `R1` | `R1` | `PB10` | **Pull-down `IPD` / High** |
| **12** | `▲` | `TRIANGLE` | `PE15` | Pull-up `IPU` / Low |
| **11** | `●` | `CIRCLE` | `PE14` | Pull-up `IPU` / Low |
| **10** | `×` | `CROSS` | `PE13` | Pull-up `IPU` / Low |
| **9** | `PS` | `PS` | `PE12` | Pull-up `IPU` / Low |
| **8** | `↓` | `DOWN` | `PE11` | Pull-up `IPU` / Low |
| **7** | `←` | `LEFT` | `PE10` | Pull-up `IPU` / Low |
| **6** | `↑` | `UP` | `PE9` | Pull-up `IPU` / Low |
| **5** | `→` | `RIGHT` | `PE8` | Pull-up `IPU` / Low |
| **4** | `L2` | `L2` | `PB0` | Pull-up `IPU` / Low |
| **3** | `V` | `VCC+3.3V` | 3.3V | High supply for `L1` / `R1` |
| **2** | `L1` | `L1` | `PE7` | **Pull-down `IPD` / High** |
| **1** | `G` | `GND` | Ground | Common ground |

---

## 6. USB, Debug & Boot Control Pins

| Function | MCU Pin | Notes |
|---|---|---|
| **USBHS D- / D+** | `PB6` / `PB7` | Native USB 2.0 High-Speed PHY |
| **SWDIO / SWCLK** | `PA13` / `PA14` | SWD debug/flash interface (JTAG disabled, SWD preserved) |
| **Debug UART TX** | `PA2` | `USART2_TX` (115200 8N1), not broken out on v0.2.0 |
| **BOOT0 Switch** | `BOOT0` | Slide to `1` for WCH ISP Bootloader (WebUSB flashing); return to `0` for normal boot |
| **BOOT1 Resistor** | `BOOT1` | 0Ω resistor on the right side of the board; solder to `0` side |
| **Unused Pins** | `PA0`, `PB4`, `PB5`, `PA15`, `PC0–PC3`, `PE0`, `PE2–PE6`, `PC10`, `PC12` | Unconnected on v0.2.0 |

# DS4 Gamepad Configurator - FAQ

> Version: v0.2.0 · Last Updated: 2026-12-04

---

## 1. Hardware & Soldering

### 1.1 PCB Fabrication Parameters & Coupons

For detailed fabrication notes, refer to the `README` inside the corresponding hardware version folder of the main repository. The v0.2.0 Gerber archive can be downloaded directly from the main repository:

- Gerber archive: [panel-v0.2.0.zip](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/hardware/v0.2.0/panel-v0.2.0.zip)
- Recommended fab house: JLCPCB (you can claim a free trial coupon before placing your order).

Confirm the following core parameters when ordering:

| Parameter | Value |
|---|---|
| Layers | **4 layers** |
| Board Thickness | **1.2 mm** |
| Impedance | Enable **Impedance Control** and select stackup **`JLC04121H-7628`** |

![JLCPCB fabrication parameters reference](images/jlc-order-1.png)

![JLCPCB order page reference](images/jlc-order-2.png)

### 1.2 BOM & Part Selection

Download the v0.2.0 BOM from the main repository: [BOM_panel v0.2.0.xlsx](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/hardware/v0.2.0/BOM_panel%20v0.2.0.xlsx).

The sheet includes Taobao links tested by the author. These stores are not necessarily the cheapest options, but they are less likely to cause issues, and they are not advertisements. If you prefer better pricing, feel free to source parts with matching specifications from other sellers.

### 1.3 Analog Stick Selection (TMR / Hall / Potentiometer)

- **TMR sticks** are recommended first.
- Whether choosing TMR or Hall-effect sticks, **make sure to buy the DS5 (DualSense) version**.
- Any version of potentiometer sticks can be used. If an axis turns out inverted after assembly, simply enable Axis Invert on the "Joysticks" page of the web configurator.

### 1.4 Button Flex Cable Selection

This mainboard must be paired with a compatible button flex cable:

1. **Original PS4 conductive rubber flex cable** (mates with the 19-pin gold-finger pads on the front)
2. **Huaminglou (花明楼) V2.1 flex cable** / **V3SU flex cable**

   ![Huaminglou DS4 FPC AIO V2.1 Flex Cable](images/花明楼排线.png)

3. **Open-source flex cable**: [ProShock ps4 FPC Open-Source Flex Cable (OSHWHub)](https://oshwhub.com/helloworldztr/project_vedmiblb) by [helloworldztr](https://oshwhub.com/helloworldztr)

> **Testing Note**: The author has **only physically tested the Huaminglou V2.1 flex cable**. All other options (original flex cable, V3SU, and ProShock) have not been tested on real hardware—please verify pinout and compatibility before use.

### 1.5 Soldering & Board Cleaning

- A **hot plate paired with a soldering iron** is recommended for assembling this board.
- After soldering, clean flux residue using **99% industrial alcohol** (or 99% anhydrous ethanol / IPA) with a **cleaning sponge**. Flux remover (board wash) is not recommended because some formulations may be toxic; work in a ventilated area and keep away from open flames.

![Cleaning sponge](images/cleaning-sponge.png)

![99% industrial alcohol](images/alcohol-99.png)

- The **0Ω resistor** on the right side of the board selects whether `BOOT1` is pulled high or low. For normal operation, solder the 0Ω resistor to the **0** side as shown below:

![BOOT1 0Ω resistor position](images/boot1-0ohm.jpg)

### 1.6 Pre-Power-Up Checks

- Before applying power, always check for a short between **VCC and GND** using the continuity (buzzer) mode of a multimeter.
- Every button has a dedicated test pad so you can check for pin-to-pin solder bridges.

### 1.7 Soldering Troubleshooting

**No response after power-up**

Check in the following order:

1. Check for a short between **VCC and GND**.
2. Check that the **5V** and **3.3V** test pads measure normal voltage.
3. Check for a short between USB **`D+` and `D-`**.
4. Check continuity from the MCU's `D+` / `D-` pins to the USB connector's `D+` / `D-` pins.
5. Once all of the above pass, slide the **BOOT0** switch on the bottom of the board to **1** and plug in the USB cable; the PC should detect the device. [UsbTreeView](https://www.uwe-sieber.de/usbtreeview_e.html) is recommended to verify USB enumeration.

**Detected and flashable with BOOT0 = 1, but no response with BOOT0 = 0**

If the PC detects a device and flashes firmware normally when **BOOT0** is set to **1**, but shows no response when reconnected after sliding **BOOT0** back to **0**, it is usually caused by a crystal oscillator soldering issue. Check the following:

1. **Crystal oscillator cold solder joint**: The crystal is not soldered properly (cold joint); resolder the crystal oscillator.
2. **MCU crystal pin cold solder joint**: The MCU pins connected to the crystal have cold solder joints; touch up and resolder those MCU pins.

**Two pins where a solder bridge is acceptable**

The two pins shown below share the same copper pour. A solder bridge between them is normal and will not affect operation even if not completely cleaned:

![EDA view: two pins sharing the same copper pour](images/pin-bridge-ok-eda.png)

![Photo example: acceptable solder bridge](images/pin-bridge-ok-photo.jpg)

**Repeated USB disconnects**

Check in the following order:

1. Try another USB cable confirmed to support data transfer.
2. Try a different USB port on your PC.
3. Clean the **inside of the Type-C receptacle** repeatedly with industrial alcohol. Using excess flux when soldering the Type-C port can leave residue on the internal contacts and cause intermittent disconnects; thoroughly cleaning out the flux resolves this.

## 2. Flashing & Drivers

Before flashing, bind the WinUSB driver so the browser can access the chip (only required once):

1. Slide the **BOOT0** switch on the bottom of the board to **1**
2. Connect the board to your PC via USB
3. Download and install [Zadig](https://zadig.akeo.ie/)
4. Double-click to open Zadig

    ![Zadig main window](../images/guide/zadig-1-open.png)

5. Click **Options**, then click **List All Devices**

    ![Click List All Devices in Options menu](../images/guide/zadig-2-list-all-devices.png)

6. Find the device with USB ID **4348 55E0** and install the **WinUSB** driver

    ![Select USB ID 4348 55E0 and install WinUSB driver](../images/guide/zadig-3-install-driver.png)

7. Wait for driver installation to complete

    ![Driver installation complete](../images/guide/zadig-4-installed.png)

8. Return to this page, click Connect in the top-right, choose the WinChipHead device, and click Connect

    ![Select WinChipHead device in browser picker](../images/guide/zadig-5-webusb-connect.png)

9. You are now connected and ready to flash

> **After flashing completes, slide BOOT0 back to 0 and power-cycle the board so it boots into the new firmware.**

## 3. Web Configurator & Features

### 3.1 Unable to Connect to the Configurator

- Use **Chrome or Edge** and open the site over `https://` or `http://localhost` (do not double-click a local `index.html`).
- If automatic switching into configuration mode fails, **hold the `Share` button while re-plugging the USB cable**, or **press the `RST` button on the board** to enter CDC configuration mode, then click Connect in the top-right.

### 3.2 Stick Calibration & Deadzone

- During center sampling or range tracking in the calibration wizard, the mapped output stays fixed at the `2048` midpoint; this is normal and returns to regular mapping after saving.
- Deadzone is configured in 12-bit ADC counts (`0–2047`), allowing fine adjustment based on measured stick drift.

### 3.3 Button Mapping, Macros & Profiles

- **26 physical inputs** (including extension buttons) support single-key, chorded, and disabled mappings; click Save in the top bar to write changes to Flash.
- **8 independent macro slots** support live recording and manual editing; `BLOCK_TRIGGER` is enabled by default so triggering a macro suppresses the trigger key's native output.
- **4 independent profiles** are supported. With Blind Switch enabled on the "Board" page, hold `Share + △ / □ / ○ / ×` for 3 seconds in gaming mode to switch profiles.

## 4. 8 kHz Performance, Latency & Testing Tools

### 4.1 Applying Polling Rate Changes

After changing the USB polling rate, click Save in the top bar to write to firmware, then click Disconnect & Reboot for the new polling rate to take effect.

### 4.2 JIT Late Loading

When enabled, the firmware uses digital PLL late-loading to minimize sample-to-USB latency. If compatibility issues occur with legacy USB hubs or specific hosts, disable JIT for the current profile on the "Board" page to fall back to compatible mode.

### 4.3 Recommended Polling Rate & Latency Tools

- Desktop software: [ControllerMeta](https://www.controllermeta.com/)
- Online tester: [DS Toolbox](https://ds.evua.cc/)

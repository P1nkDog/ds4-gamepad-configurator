# Changelog

> Current Version: v0.2.0 · Last Updated: 2026-12-04

Major release history for the **CH32V307 8kHz DS4 Gamepad Firmware**, **v0.2.0 PCB**, and **Web Configurator**.

---

## v0.2.0 (2026-12-04)

### Web Configurator ([ds4-gamepad-configurator](https://github.com/P1nkDog/ds4-gamepad-configurator))
- **26-Input Dynamic Button Remapping & Debounce**: Supports single, chorded, and disabled mappings plus `0–50 ms` constant-window debouncing.
- **8-Slot Macro Engine**: Online live recording (`MSP_CMD_INPUT_SNAPSHOT` `0x1B`), step sequence editor, trigger modes, and `BLOCK_TRIGGER`.
- **4 Independent Profiles & JSON Import/Export**: Custom profile names, single-profile export, full-board backup, and macro fragment import/export.
- **One-Click Soft-Switch to CDC**: Uses WebHID Feature Report `0xF0` to reboot from gaming mode into CDC config mode without replugging.
- **Bilingual UI & Dark Default Theme**: In-place EN/ZH switching, dark/light theme toggle with anti-flash boot script.
- **Upgraded Docs Center**: Added top-bar category tabs, bilingual technical/support guides, and an image preview lightbox.

### Firmware & Hardware ([8khz-ds4-gamepad-ch32v307](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307))
- **v0.2.0 Production PCB Pinout**: Finalized 26-button and dual-stick pinout; debug UART moved to `PA2` (`USART2_TX`).
- **JIT Late-Loading & Dual ADC+DMA**: Added TIM4 digital PLL late-loading ([`usb_jit.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_jit.c)) and 4.33 μs interrupt-free dual-ADC sampling ([`input_adc_dma.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/input/input_adc_dma.c)).
- **Dual-Layer A/B Flash Storage**: 40 KB power-safe storage (5 A/B pairs) with 3s `Share + △/□/○/×` blind profile switching.
- **MSP v0.2 / Firmware v0.2.0**: Added commands `0x1B–0x1E` and CDC TX drain window before `MSP_CMD_REBOOT`.
- **Latency Benchmark Suite**: Added [`tools/latency_benchmark/`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/tree/master/tools/latency_benchmark) scripts for `.sr` capture, streaming analysis, and plotting.

---

## v0.1.0 (2026-10-28)

- Initial release: 8kHz DS4 HID reporting (250 Hz – 8000 Hz), Web Serial MSP v1 stick calibration/deadzone/polling rate config, and WebUSB WCH ISP flashing.

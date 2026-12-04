# End-to-End Latency Testing Guide

> Version: v0.2.0 · Last Updated: 2026-12-04

This guide covers the **hardware probe latency measurement tools, test wiring & methodology, oscilloscope/logic-analyzer data downloads, and analysis charts** for the CH32V307 8kHz DS4 gamepad.

---

## 1. Core Source Files

| Component | File | Responsibility |
|---|---|---|
| **Firmware Probe** | [`firmware/Driver/stat/lat_probe.h`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/stat/lat_probe.h) / [`lat_probe.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/stat/lat_probe.c) | 4-channel `D0–D3` hardware test probes and asynchronous stimulus generator |
| **JIT Scheduler** | [`firmware/Driver/usb/usb_jit.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_jit.c) / [`usb_jit.h`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_jit.h) | TIM4 digital PLL late-loading and lock/margin diagnostics |
| **DS4 TX** | [`firmware/Driver/ds4/ds4_driver.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/ds4/ds4_driver.c) | Latches `D2` and toggles `D3` on every `EP1 IN ACK` |
| **Capture** | [`tools/latency_benchmark/capture_la.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/capture_la.py) | Captures 4-channel `.sr` files via `u3la-engine.exe` |
| **Analyzer** | [`tools/latency_benchmark/analyze_sr.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/analyze_sr.py) | Streaming `.sr` parser generating `summary.json`, `report.md`, `e2e_events.csv` |
| **Plotter** | [`tools/latency_benchmark/plot_report.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/plot_report.py) | Generates distribution/CDF, time-series, USB ACK margin, and zoomed waveform PNGs |
| **Comparison** | [`tools/latency_benchmark/compare_runs.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/compare_runs.py) | Cross-run comparison table and CDF/boxplot charts |

---

## 2. Testing Tools

1. **On-Chip Hardware Probe (`LAT_PROBE_ENABLE = 1`)**: Uses pins `PD5`, `PD6`, `PD7`, and `PB3` to measure true physical-edge-to-`EP1 IN ACK` latency with zero external optical sensors.
2. **Logic Analyzer / Oscilloscope**:
   - **Logic Analyzer**: [CH32H417WEU6 USB 3.0 Logic Analyzer](https://github.com/P1nkDog/U3LogicAnalyzer-WEU6) (100 MHz, 10 s streaming `.sr` capture).
   - **Oscilloscope**: Direct microsecond-level verification of stimulus edges, `EP1 IN ACK` latch timing, and jitter.
3. **Python Analysis Suite (`tools/latency_benchmark/`)**: Automated `.sr` parsing, edge pairing, percentile statistics, and high-DPI chart generation.

---

## 3. Test Methodology

### 3.1 4-Channel Probe Mapping

Enable `#define LAT_PROBE_ENABLE 1` in [`firmware/Driver/stat/lat_probe.h`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/stat/lat_probe.h) and select `LAT_PROBE_TARGET`:

| Channel | MCU Pin | Signal | Purpose |
|---|---|---|---|
| **`D0`** | `PD5` (`BTN5`) | Async square wave (`10037 μs` half-period ≈ 49.8 Hz) | **Physical transition `t0`** |
| **`D1`** | `PD6` (`BTN6`) | `gamepad_process() + ds4_process()` window | Rising edge = sample start; pulse width = CPU+ADC time |
| **`D2`** | `PD7` (`BTN7`) | Latched `RX` or `R3` state at `EP1 IN ACK` | **`D0` edge → `D2` edge = full E2E latency** |
| **`D3`** | `PB3` (`BTN8`) | Toggles on every `EP1 IN ACK` | Edge spacing = actual USB polling period (`125 μs` @ 8kHz) |

### 3.2 Wiring for Button vs. Stick

- **Button E2E (`LAT_PROBE_TARGET_BUTTON`)**: Short `PD5` (`D0`) directly to **`PE1` (`R3`)**; do not press R3 manually during capture. (`HIGH → LOW` = Press, `LOW → HIGH` = Release).
- **Stick E2E (`LAT_PROBE_TARGET_STICK`)**: Connect `PD5` (`D0`) to **`PA6` (`RX`)** through a current-limiting resistor.

### 3.3 Capture & Analysis Commands

```powershell
python tools/latency_benchmark/capture_la.py --name button_r3_8k_jit --samplerate 100M --duration-ms 10000 --threshold-v 1.65
python tools/latency_benchmark/analyze_sr.py tools/local/captures/button_r3_8k_jit.sr --target button
python tools/latency_benchmark/plot_report.py tools/local/captures/button_r3_8k_jit
```

---

## 4. Oscilloscope Data Downloads

> **Pending Assets**: Download links for raw oscilloscope captures and test conditions will be added once files are placed in `docs/`.

- **8kHz + JIT Enabled (Button / Stick) Raw Data**: `[Pending: oscilloscope data download link]`
- **8kHz Compatible / 1kHz Baseline Data**: `[Pending: baseline data download link]`

---

## 5. Data Analysis Charts

> **Pending Assets**: Oscilloscope screenshots and [`plot_report.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/plot_report.py) / [`compare_runs.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/compare_runs.py) charts will be embedded here.

- **E2E Latency Distribution & CDF**: `[Pending: distribution & CDF chart]`
- **Oscilloscope Trigger Waveform**: `[Pending: oscilloscope waveform screenshot]`
- **8kHz USB ACK Period & JIT Margin**: `[Pending: USB ACK & margin chart]`

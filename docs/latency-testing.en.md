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
3. **Python Analysis Suite ([`tools/latency_benchmark/`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/tree/master/tools/latency_benchmark))**: Automated `.sr` parsing, edge pairing, percentile statistics, and high-DPI chart generation.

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

## 4. Measured Benchmark Results & Raw Data Downloads

The following 4 datasets were captured on firmware commit `f1b7011d` with **JIT Late-Loading enabled**, using a logic analyzer at **100 MHz for 10 s** (`1,000,000,000` samples per run) across **1kHz vs. 8kHz** and **Button (`R3/PE1`) vs. Stick (`RX/PA6`)**.

### 4.1 Summary of Measured Metrics

| Condition | Target | Effective Rate | NAKs | E2E Min | E2E Mean | E2E P50 | E2E P95 | E2E P99 | E2E Max | JIT Lead P50 | CPU+ADC Mean |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **8kHz + JIT** | Button (`R3`) | `7999.38 Hz` | 2 (`0.0025%`) | `31.28 μs` | **`92.09 μs`** | `93.87 μs` | `138.58 μs` | `139.11 μs` | `139.51 μs` | `32.03 μs` | `17.39 μs` |
| **8kHz + JIT** | Stick (`RX`) | `7998.58 Hz` | 5 (`0.0063%`) | `46.82 μs` | **`107.90 μs`** | `109.25 μs` | `154.51 μs` | `155.04 μs` | `409.76 μs` | `47.86 μs` | `17.07 μs` |
| **1kHz + JIT** | Button (`R3`) | `999.97 Hz` | 0 (`0.0000%`) | `49.62 μs` | **`533.95 μs`** | `534.27 μs` | `979.43 μs` | `1013.29 μs` | `1014.82 μs` | `32.05 μs` | `17.46 μs` |
| **1kHz + JIT** | Stick (`RX`) | `999.97 Hz` | 0 (`0.0000%`) | `63.19 μs` | **`547.65 μs`** | `547.45 μs` | `992.43 μs` | `1013.89 μs` | `1015.24 μs` | `32.43 μs` | `17.14 μs` |

> **Key Takeaways**:
> - **8kHz + JIT**: Button E2E latency averages **`92.09 μs` (0.092 ms)** and Stick E2E latency averages **`107.90 μs` (0.108 ms)**; press (`91.81 μs`) and release (`92.38 μs`) are virtually symmetric.
> - **1kHz + JIT**: Bounded by the `1000 μs` USB frame period, asynchronous inputs wait ~0.5 frame (`~500 μs`) on average plus JIT lead time, yielding `533.95 μs` (button) and `547.65 μs` (stick).
> - **Per-Frame Processing**: Single-frame `CPU+ADC` sampling & packing consistently takes only **`~17.1–17.5 μs`**.

### 4.2 Raw `.sr` Captures & Verification Files

All raw captures (sigrok `.sr`, PulseView `.pvs`) and parsed outputs (`summary.json`, `e2e_events.csv`) are stored under [`docs/data/latency_261204/`](https://github.com/P1nkDog/ds4-gamepad-configurator/tree/main/docs/data/latency_261204) for download and independent verification via PulseView or [`analyze_sr.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/analyze_sr.py):

| Run | Raw Capture (`.sr`) | PulseView Session (`.pvs`) | Summary (`.json`) | Event Log (`.csv`) |
|---|---|---|---|---|
| **8kHz + JIT Button (`R3`)** | [8k-jit-BUTTON-f1b7011d.sr](data/latency_261204/8k-jit-BUTTON-f1b7011d.sr) | [8k-jit-BUTTON-f1b7011d.pvs](data/latency_261204/8k-jit-BUTTON-f1b7011d.pvs) | [summary.json](data/latency_261204/8k-jit-button/summary.json) | [e2e_events.csv](data/latency_261204/8k-jit-button/e2e_events.csv) |
| **8kHz + JIT Stick (`RX`)** | [8k-jit-STICK-f1b7011d.sr](data/latency_261204/8k-jit-STICK-f1b7011d.sr) | [8k-jit-STICK-f1b7011d.pvs](data/latency_261204/8k-jit-STICK-f1b7011d.pvs) | [summary.json](data/latency_261204/8k-jit-stick/summary.json) | [e2e_events.csv](data/latency_261204/8k-jit-stick/e2e_events.csv) |
| **1kHz + JIT Button (`R3`)** | [1k-jit-BUTTON-f1b7011d.sr](data/latency_261204/1k-jit-BUTTON-f1b7011d.sr) | [1k-jit-BUTTON-f1b7011d.pvs](data/latency_261204/1k-jit-BUTTON-f1b7011d.pvs) | [summary.json](data/latency_261204/1k-jit-button/summary.json) | [e2e_events.csv](data/latency_261204/1k-jit-button/e2e_events.csv) |
| **1kHz + JIT Stick (`RX`)** | [1k-jit-STICK-f1b7011d.sr](data/latency_261204/1k-jit-STICK-f1b7011d.sr) | [1k-jit-STICK-f1b7011d.pvs](data/latency_261204/1k-jit-STICK-f1b7011d.pvs) | [summary.json](data/latency_261204/1k-jit-stick/summary.json) | [e2e_events.csv](data/latency_261204/1k-jit-stick/e2e_events.csv) |

---

## 5. Data Analysis Charts

The charts below were generated directly from the four `.sr` captures above using [`plot_report.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/plot_report.py) and [`compare_runs.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/compare_runs.py).

### 5.1 1kHz vs. 8kHz Cross-Run Comparison (Button & Stick)

![1kHz vs 8kHz Button and Stick E2E Latency Comparison](images/latency/comparison_all.png)

### 5.2 8kHz + JIT Button (`R3/PE1`) Detailed Charts

- **E2E Latency Distribution & CDF**:
  ![8kHz JIT Button E2E Latency Distribution and CDF](images/latency/8k-jit-button/01_e2e_latency_dist.png)
- **8kHz USB ACK Period & JIT Margin**:
  ![8kHz JIT Button USB ACK Period and JIT Margin](images/latency/8k-jit-button/03_usb_ack_and_margin.png)
- **4-Channel Zoomed Trigger Waveform**:
  ![8kHz JIT Button 4-Channel Zoomed Waveform](images/latency/8k-jit-button/04_waveform_zoom.png)
- **10 s Full Timeline**:
  ![8kHz JIT Button 10s Timeline](images/latency/8k-jit-button/02_e2e_and_jit_timeline.png)

### 5.3 8kHz + JIT Stick (`RX/PA6`) Detailed Charts

- **E2E Latency Distribution & CDF**:
  ![8kHz JIT Stick E2E Latency Distribution and CDF](images/latency/8k-jit-stick/01_e2e_latency_dist.png)
- **8kHz USB ACK Period & JIT Margin**:
  ![8kHz JIT Stick USB ACK Period and JIT Margin](images/latency/8k-jit-stick/03_usb_ack_and_margin.png)
- **4-Channel Zoomed Trigger Waveform**:
  ![8kHz JIT Stick 4-Channel Zoomed Waveform](images/latency/8k-jit-stick/04_waveform_zoom.png)
- **10 s Full Timeline**:
  ![8kHz JIT Stick 10s Timeline](images/latency/8k-jit-stick/02_e2e_and_jit_timeline.png)

### 5.4 1kHz + JIT Baseline Latency Distributions

- **1kHz + JIT Button (`R3/PE1`) Distribution & CDF**:
  ![1kHz JIT Button E2E Latency Distribution and CDF](images/latency/1k-jit-button/01_e2e_latency_dist.png)
- **1kHz + JIT Stick (`RX/PA6`) Distribution & CDF**:
  ![1kHz JIT Stick E2E Latency Distribution and CDF](images/latency/1k-jit-stick/01_e2e_latency_dist.png)

# 端到端延迟测试指南

> 版本：v0.2.0 · 最后更新：2026-12-04

本文介绍 CH32V307 8kHz DS4 手柄的 **硬件探针端到端延迟测试工具、测试接线方法、示波器/逻辑分析仪数据下载与分析图表**。

---

## 1. 核心源码清单

| 模块 | 核心文件 | 职责 |
|---|---|---|
| **固件探针** | [`firmware/Driver/stat/lat_probe.h`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/stat/lat_probe.h) / [`lat_probe.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/stat/lat_probe.c) | `D0~D3` 4 路硬件测试探针与异步激励信号发生 |
| **晚装填调度** | [`firmware/Driver/usb/usb_jit.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_jit.c) / [`usb_jit.h`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_jit.h) | TIM4 数字 PLL 锁相晚装填与锁相/裕量诊断 |
| **DS4 发送** | [`firmware/Driver/ds4/ds4_driver.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/ds4/ds4_driver.c) | `EP1 IN ACK` 回调触发 `D2` 锁存与 `D3` 翻转 |
| **采集脚本** | [`tools/latency_benchmark/capture_la.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/capture_la.py) | 调用 `u3la-engine.exe` 一键采集 4 通道 `.sr` 波形 |
| **分析脚本** | [`tools/latency_benchmark/analyze_sr.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/analyze_sr.py) | 流式解析 `.sr`，输出 `summary.json`、`report.md`、`e2e_events.csv` |
| **出图脚本** | [`tools/latency_benchmark/plot_report.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/plot_report.py) | 生成延迟分布/CDF、时间序列、USB ACK 裕量、局部放大波形图 |
| **对比脚本** | [`tools/latency_benchmark/compare_runs.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/compare_runs.py) | 多组条件（如 1kHz vs 8kHz、开启/关闭 JIT）横向对比 |

---

## 2. 延迟测试工具

1. **固件内建硬件探针（`LAT_PROBE_ENABLE = 1`）**
   - 利用主板预留的扩展键引脚 `PD5`、`PD6`、`PD7`、`PB3` 输出精确硬件电平边沿，无需外接光电传感器即可测量「物理电平跳变 → USB `EP1 IN ACK` 完成」的真实端到端延迟。
2. **逻辑分析仪 / 示波器**
   - **逻辑分析仪**：[CH32H417WEU6 USB 3.0 逻辑分析仪](https://github.com/P1nkDog/U3LogicAnalyzer-WEU6)（支持 100 MHz 采样率、10 s 连续流式采集 `.sr`）。
   - **示波器**：用于直接捕获激励信号与 `EP1 IN ACK` 锁存沿的微秒级波形、抖动与边界情况验证。
3. **自动化分析与出图工具链（[`tools/latency_benchmark/`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/tree/master/tools/latency_benchmark)）**
   - Python 脚本自动完成 `.sr` 流式解析、按键/摇杆边沿配对、P50/P95/P99/Max 统计与高分辨率图表绘制。

---

## 3. 延迟测试方法

### 3.1 4 通道接线定义

在 [`firmware/Driver/stat/lat_probe.h`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/stat/lat_probe.h) 中开启 `#define LAT_PROBE_ENABLE 1`，并通过 `LAT_PROBE_TARGET` 选择测试目标：

| 通道 | MCU 引脚 | 信号含义 | 测量用途 |
|---|---|---|---|
| **`D0`** | `PD5` (`BTN5`) | 异步矩形波激励（半周期 `10037 μs` ≈ 49.8 Hz） | **物理跳变起点 `t0`** |
| **`D1`** | `PD6` (`BTN6`) | `gamepad_process() + ds4_process()` 执行窗口 | 上升沿 = 采样起点；脉宽 = 单帧 CPU+ADC 耗时 |
| **`D2`** | `PD7` (`BTN7`) | `EP1 IN ACK` 时刻锁存本帧 `RX` 或 `R3` 状态 | **`D0` 边沿 → `D2` 边沿 = 完整端到端延迟** |
| **`D3`** | `PB3` (`BTN8`) | 每次 `EP1 IN ACK` 翻转一次电平 | 相邻边沿间距 = 主机真实轮询周期（8kHz = `125 μs`） |

### 3.2 按键与摇杆测试接线

- **按键端到端延迟（`LAT_PROBE_TARGET_BUTTON`）**：
  - 将 `PD5`（`D0`）直接短接到 **`PE1`（`R3` 右摇杆按下）**，测试期间勿手动按 R3。
  - `PE1` 为低电平有效：`PD5` 下降沿（`HIGH → LOW`）对应 **按下**，上升沿（`LOW → HIGH`）对应 **松开**。
- **摇杆端到端延迟（`LAT_PROBE_TARGET_STICK`）**：
  - 将 `PD5`（`D0`）经限流电阻连接到 **`PA6`（`RX` 右摇杆 X 轴）**，产生全幅跳变激励。

### 3.3 采集与分析命令

```powershell
# 1. 采集 4 通道 100 MHz / 10 秒数据
python tools/latency_benchmark/capture_la.py --name button_r3_8k_jit --samplerate 100M --duration-ms 10000 --threshold-v 1.65

# 2. 解析按键或摇杆端到端延迟
python tools/latency_benchmark/analyze_sr.py tools/local/captures/button_r3_8k_jit.sr --target button
python tools/latency_benchmark/analyze_sr.py tools/local/captures/stick_rx_8k_jit.sr --target stick

# 3. 生成 4 张分析图
python tools/latency_benchmark/plot_report.py tools/local/captures/button_r3_8k_jit

# 4. 多组横向对比
python tools/latency_benchmark/compare_runs.py tools/local/captures/button_r3_8k_jit tools/local/captures/stick_rx_8k_jit -o tools/local/captures/comparison.png
```

---

## 4. 实测数据示例与原始文件下载

以下为固件版本 `f1b7011d` 在 **开启 JIT 极速晚装填** 条件下，使用逻辑分析仪（100 MHz 采样率、连续采集 10 s）测得的 **1kHz vs 8kHz**、**按键（`R3/PE1`）vs 摇杆（`RX/PA6`）** 4 组实测对照数据，可供参考与复现验证。

### 4.1 四组实测核心指标汇总

| 测试条件 | 目标 | 有效回报率 | NAK 次数 | E2E Min | E2E Mean | E2E P50 | E2E P95 | E2E P99 | E2E Max | JIT 提前量 P50 | CPU+ADC 耗时 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **8kHz + JIT** | 按键 (`R3`) | `7999.38 Hz` | 2 (`0.0025%`) | `31.28 μs` | **`92.09 μs`** | `93.87 μs` | `138.58 μs` | `139.11 μs` | `139.51 μs` | `32.03 μs` | `17.39 μs` |
| **8kHz + JIT** | 摇杆 (`RX`) | `7998.58 Hz` | 5 (`0.0063%`) | `46.82 μs` | **`107.90 μs`** | `109.25 μs` | `154.51 μs` | `155.04 μs` | `409.76 μs` | `47.86 μs` | `17.07 μs` |
| **1kHz + JIT** | 按键 (`R3`) | `999.97 Hz` | 0 (`0.0000%`) | `49.62 μs` | **`533.95 μs`** | `534.27 μs` | `979.43 μs` | `1013.29 μs` | `1014.82 μs` | `32.05 μs` | `17.46 μs` |
| **1kHz + JIT** | 摇杆 (`RX`) | `999.97 Hz` | 0 (`0.0000%`) | `63.19 μs` | **`547.65 μs`** | `547.45 μs` | `992.43 μs` | `1013.89 μs` | `1015.24 μs` | `32.43 μs` | `17.14 μs` |

> **结果说明**：
> - **8kHz + JIT**：按键端到端平均延迟 **`92.09 μs`（0.092 ms）**，摇杆端到端平均延迟 **`107.90 μs`（0.108 ms）**；按下（`91.81 μs`）与松开（`92.38 μs`）基本对称。
> - **1kHz + JIT**：受限于 `1000 μs` USB 帧周期，随机异步输入平均等待约半个周期（`~500 μs`），加上 JIT 提前量后按键均值 `533.95 μs`、摇杆均值 `547.65 μs`。
> - **单帧处理耗时**：无论 1kHz 还是 8kHz，单帧 `CPU+ADC` 采样组包仅需 **`~17.1–17.5 μs`**。

### 4.2 原始 `.sr` 波形与分析明细下载

所有原始采集文件（sigrok `.sr`、PulseView 会话 `.pvs`）及脚本解析产物（`summary.json`、`e2e_events.csv`、`report.md`）均已随文档存放在 [`docs/data/latency_261204/`](https://github.com/P1nkDog/ds4-gamepad-configurator/tree/main/docs/data/latency_261204) 目录下，可直接下载并用 PulseView 打开或使用 [`analyze_sr.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/analyze_sr.py) 复现验证：

| 测试组 | 原始波形 (`.sr`) | PulseView 会话 (`.pvs`) | 统计摘要 (`.json`) | 逐帧事件明细 (`.csv`) |
|---|---|---|---|---|
| **8kHz + JIT 按键 (`R3`)** | [8k-jit-BUTTON-f1b7011d.sr](data/latency_261204/8k-jit-BUTTON-f1b7011d.sr) | [8k-jit-BUTTON-f1b7011d.pvs](data/latency_261204/8k-jit-BUTTON-f1b7011d.pvs) | [summary.json](data/latency_261204/8k-jit-button/summary.json) | [e2e_events.csv](data/latency_261204/8k-jit-button/e2e_events.csv) |
| **8kHz + JIT 摇杆 (`RX`)** | [8k-jit-STICK-f1b7011d.sr](data/latency_261204/8k-jit-STICK-f1b7011d.sr) | [8k-jit-STICK-f1b7011d.pvs](data/latency_261204/8k-jit-STICK-f1b7011d.pvs) | [summary.json](data/latency_261204/8k-jit-stick/summary.json) | [e2e_events.csv](data/latency_261204/8k-jit-stick/e2e_events.csv) |
| **1kHz + JIT 按键 (`R3`)** | [1k-jit-BUTTON-f1b7011d.sr](data/latency_261204/1k-jit-BUTTON-f1b7011d.sr) | [1k-jit-BUTTON-f1b7011d.pvs](data/latency_261204/1k-jit-BUTTON-f1b7011d.pvs) | [summary.json](data/latency_261204/1k-jit-button/summary.json) | [e2e_events.csv](data/latency_261204/1k-jit-button/e2e_events.csv) |
| **1kHz + JIT 摇杆 (`RX`)** | [1k-jit-STICK-f1b7011d.sr](data/latency_261204/1k-jit-STICK-f1b7011d.sr) | [1k-jit-STICK-f1b7011d.pvs](data/latency_261204/1k-jit-STICK-f1b7011d.pvs) | [summary.json](data/latency_261204/1k-jit-stick/summary.json) | [e2e_events.csv](data/latency_261204/1k-jit-stick/e2e_events.csv) |

---

## 5. 数据分析图

以下图表由 [`plot_report.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/plot_report.py) 与 [`compare_runs.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/compare_runs.py) 基于上述 4 组 `.sr` 数据自动生成。

### 5.1 1kHz vs 8kHz（按键 / 摇杆）横向对比

![1kHz vs 8kHz 按键与摇杆端到端延迟横向对比](images/latency/comparison_all.png)

### 5.2 8kHz + JIT 按键（`R3/PE1`）详细分析

- **端到端延迟分布与 CDF 曲线**：
  ![8kHz JIT 按键端到端延迟分布与 CDF](images/latency/8k-jit-button/01_e2e_latency_dist.png)
- **8kHz USB ACK 周期与 JIT 晚装填裕量**：
  ![8kHz JIT 按键 USB ACK 周期与裕量](images/latency/8k-jit-button/03_usb_ack_and_margin.png)
- **4 通道局部触发放大波形**：
  ![8kHz JIT 按键 4 通道局部放大波形](images/latency/8k-jit-button/04_waveform_zoom.png)
- **10 秒全程时间序列**：
  ![8kHz JIT 按键 10 秒时间序列](images/latency/8k-jit-button/02_e2e_and_jit_timeline.png)

### 5.3 8kHz + JIT 摇杆（`RX/PA6`）详细分析

- **端到端延迟分布与 CDF 曲线**：
  ![8kHz JIT 摇杆端到端延迟分布与 CDF](images/latency/8k-jit-stick/01_e2e_latency_dist.png)
- **8kHz USB ACK 周期与 JIT 晚装填裕量**：
  ![8kHz JIT 摇杆 USB ACK 周期与裕量](images/latency/8k-jit-stick/03_usb_ack_and_margin.png)
- **4 通道局部触发放大波形**：
  ![8kHz JIT 摇杆 4 通道局部放大波形](images/latency/8k-jit-stick/04_waveform_zoom.png)
- **10 秒全程时间序列**：
  ![8kHz JIT 摇杆 10 秒时间序列](images/latency/8k-jit-stick/02_e2e_and_jit_timeline.png)

### 5.4 1kHz + JIT 对照组延迟分布

- **1kHz + JIT 按键（`R3/PE1`）分布与 CDF**：
  ![1kHz JIT 按键端到端延迟分布与 CDF](images/latency/1k-jit-button/01_e2e_latency_dist.png)
- **1kHz + JIT 摇杆（`RX/PA6`）分布与 CDF**：
  ![1kHz JIT 摇杆端到端延迟分布与 CDF](images/latency/1k-jit-stick/01_e2e_latency_dist.png)

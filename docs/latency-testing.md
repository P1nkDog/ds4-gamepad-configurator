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
3. **自动化分析与出图工具链（`tools/latency_benchmark/`）**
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

## 4. 示波器实测数据下载

> **待补充素材**：待实测示波器数据文件上传至 `docs/` 目录后，在此补充下载链接与测试条件说明（回报率、JIT 开关状态、测试轴/按键）。

- **8kHz + JIT 开启（按键 / 摇杆）示波器原始数据**：`[待补充：示波器数据下载链接]`
- **8kHz 兼容模式 / 1kHz 对照组数据**：`[待补充：对照组数据下载链接]`

---

## 5. 数据分析图

> **待补充素材**：待补充示波器截图与 [`plot_report.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/plot_report.py) / [`compare_runs.py`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/tools/latency_benchmark/compare_runs.py) 生成的高分辨率数据分析图。

- **端到端延迟分布与 CDF 曲线**：`[待补充：延迟分布与 CDF 图]`
- **示波器实测触发波形截图**：`[待补充：示波器波形截图]`
- **8kHz USB ACK 周期与 JIT 晚装填裕量图**：`[待补充：USB ACK 与裕量分析图]`

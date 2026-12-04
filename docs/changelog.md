# 更新日志

> 当前版本：v0.2.0 · 最后更新：2026-12-04

记录 **CH32V307 8kHz DS4 手柄固件**、**v0.2.0 硬件 PCB** 与 **网页配置器** 的主要版本演进。

---

## v0.2.0（2026-12-04）

### 网页配置器（[ds4-gamepad-configurator](https://github.com/P1nkDog/ds4-gamepad-configurator)）
- **新增 26 路按键动态重映射与独立消抖**：支持单键、多键组合（Chord）与禁用映射，支持 `0~50 ms` 恒定毫秒窗口消抖配置。
- **新增 8 槽位在线宏引擎**：支持在线实时录制（`MSP_CMD_INPUT_SNAPSHOT` `0x1B`）、手动编辑动作序列、触发条件与 `BLOCK_TRIGGER` 开关。
- **新增 4 套独立配置与导入导出**：支持配置槽位名称自定义、单套配置 / 全板完整备份 / 宏片段 JSON 导入导出。
- **新增免拔插软切 CDC 模式**：在游戏模式下点击「连接」可通过 WebHID Feature Report `0xF0` 自动重启切入配置模式，无需每次按住 Share 拔插。
- **新增中英双语与深色默认主题**：支持左下角无刷新中英切换、深/浅主题切换及首屏防白闪。
- **升级文档中心**：新增分类筛选导航、双语文档（使用指南、MSP 协议指南、硬件引脚指南、延迟测试指南、整体架构、常见问题、问题反馈、更新日志）与图片点击放大灯箱。

### 固件与硬件（[8khz-ds4-gamepad-ch32v307](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307)）
- **v0.2.0 正式版 PCB 定型**：确认 26 路按键与双摇杆引脚映射，移除模板遗留 LED，调试串口迁移至 `PA2` (`USART2_TX`)。
- **极速晚装填（JIT）与双 ADC+DMA**：新增 `TIM4` 数字 PLL 晚装填调度（[`usb_jit.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_jit.c)）与 4.33 μs 双 ADC 同步无中断采样（[`input_adc_dma.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/input/input_adc_dma.c)），大幅压低 8kHz 端到端延迟与抖动。
- **双层 A/B 扇区配置存储**：扩展为 40 KB（5 组 A/B 扇区）掉电安全存储，支持 `Share + △/□/○/×` 长按 3 秒盲切配置。
- **MSP 协议升级至 v0.2 / 固件 v0.2.0**：扩展 `0x1B~0x1E` 命令，修复 `MSP_CMD_REBOOT` 时 CDC 硬件端点未排空导致的误报问题。
- **延迟基准工具集**：新增 [`tools/latency_benchmark/`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/tree/master/tools/latency_benchmark) 逻辑分析仪采集、流式解析与高分辨率出图脚本。

---

## v0.1.0（2026-10-28）

- 初始版本发布：支持 CH32V307 8kHz DS4 HID 上报（250 Hz ~ 8000 Hz）、Web Serial MSP v1 基础配置（摇杆校准/死区、回报率）、WebUSB WCH ISP 在线/本地固件烧录。

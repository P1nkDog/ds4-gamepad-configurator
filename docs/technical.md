# 整体固件与配置网页架构

> 版本：v0.2.0 · 最后更新：2026-12-04

本文档从全局视角描述 **CH32V307 8kHz DS4 手柄固件** 与 **纯浏览器端网页配置器** 的整体架构、核心源码模块、双模式运行链路与 Flash 配置存储模型。

---

## 1. 系统总览与核心源码清单

整个系统由 **MCU 固件（[8khz-ds4-gamepad-ch32v307](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307)）** 与 **零构建网页配置器（[ds4-gamepad-configurator](https://github.com/P1nkDog/ds4-gamepad-configurator)）** 两端组成，依据设备所处模式通过三条互不干扰的 USB 通道交互：

| 运行模式 | USB 身份 / 接口 | 网页端核心文件 | 固件端核心文件 |
|---|---|---|---|
| **游戏模式 (HID)** | DS4 手柄 (`054C:09CC`, 480 Mbps USBHS) | [`js/cdc_switch.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/cdc_switch.js)（WebHID 软切） | [`firmware/App/main.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/App/main.c)、[`Driver/ds4/ds4_driver.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/ds4/ds4_driver.c)、[`Driver/gamepad/gamepad.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/gamepad/gamepad.c)、[`Driver/usb/usb_jit.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_jit.c) |
| **配置模式 (CDC)** | 虚拟串口 (`0331:0001`, MSP v1) | [`js/serial.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/serial.js)、[`js/msp.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/msp.js)、[`js/pages/config.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/pages/config.js)、[`js/profile_io.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/profile_io.js)、[`js/tabs/`](https://github.com/P1nkDog/ds4-gamepad-configurator/tree/main/js/tabs) | [`firmware/Driver/cdc/cdc_driver.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/cdc/cdc_driver.c)、[`Driver/msp/msp_handler.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/msp/msp_handler.c)、[`Config/config.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Config/config.c) |
| **烧录模式 (ISP)** | WCH Bootloader (`4348:55E0`) | [`js/webusb.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/webusb.js)、[`js/protocol.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/protocol.js)、[`js/flasher.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/flasher.js)、[`js/format.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/format.js)、[`js/pages/flash.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/pages/flash.js) | 芯片内置 Bootloader（`BOOT0 = 1` 进入） |

---

## 2. 固件端架构

### 2.1 目录结构

源码目录：[`firmware/`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/tree/master/firmware)

```text
firmware/
├── App/
│   ├── main.c                  # 主入口：初始化与 HID/CDC 双模式主循环
│   └── tusb_config.h           # TinyUSB 配置（USBHS + HID + CDC）
├── Bsp/                        # 板级初始化（时钟树 144MHz / PCLK2 72MHz）
├── Config/
│   ├── config.h / config.c     # 双层 A/B 扇区 Flash 存储引擎（40 KB）
└── Driver/
    ├── usb/                    # usb_descriptors.c（HID/CDC 路由）、usb_jit.c（TIM4 晚装填）
    ├── input/                  # input.c（26 路独立消抖）、input_adc_dma.c（双 ADC+DMA）
    ├── joystick/               # joystick.c（轴反转、死区、Q16 映射、校准状态机）
    ├── gamepad/                # gamepad.c（26 路掩码重映射、8 槽位宏引擎、盲切）
    ├── ds4/                    # ds4_driver.c（64B DS4 报告组帧、Feature 0xF0 软切）
    ├── cdc/ & msp/             # cdc_driver.c、msp_handler.c（19 条 MSP 命令）
    └── stat/                   # lat_probe.c（延迟探针）、perf_stat.c（耗时统计）
```

### 2.2 游戏模式（HID）与配置模式（CDC）主循环

1. **启动判别（`usb_desc_init()`）**：上电检测 `PB12`（Share 键）是否为低电平或命中 `BKP->DATAR1/DATAR2` 软切标志，决定进入 `USB_MODE_CDC` 或 `USB_MODE_HID`。
2. **HID 确定性发包链路**：主循环仅在 `tud_mounted() && ds4_ready_to_send() && usb_jit_try_consume_due()` 同时成立时触发一次采样与组帧，完全由主机 USB 令牌驱动，无软件定时器拍频撕裂。
   - **JIT 极速晚装填（[`usb_jit.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_jit.c)）**：开启后利用 `TIM4` 数字 PLL 锁定主机 SOF/ACK 周期，在下一帧令牌到来前踩点采样并装填，显著压低端到端延迟。
3. **CDC 调参链路**：运行 `cdc_process()` 与 `joystick_process()`，通过 MSP v1 实时读写 RAM 配置组、执行校准向导、录制宏快照并按需落盘 Flash。

### 2.3 双层 A/B 扇区 Flash 存储（[`Config/config.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Config/config.c)）

片内 Flash 末尾划出 **10 × 4 KB = 40 KB**（`0x08036000`–`0x0803FFFF`），采用 **5 组双扇区 Ping-Pong（A/B 交替擦写 + CRC32 校验 + 序列号递增）** 保证掉电安全：
- **全局硬件层（1 组 A/B）**：摇杆校准（组 1）、回报率（组 3）、全局系统参数（组 13，含快捷键盲切开关与当前激活槽位）。
- **独立配置槽位（4 组 A/B，对应 Profile 0~3）**：每套配置独立保存死区/反转/消抖（组 2）、26 路按键映射（组 4）、8 组宏（组 5~12）、配置名称（组 14）与 JIT 开关（组 15）。

---

## 3. 网页配置器架构

### 3.1 零构建原生 ES Module 结构

网页端无框架、无打包器，[`index.html`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/index.html) 直接加载原生 ES Module（源码仓库：[ds4-gamepad-configurator](https://github.com/P1nkDog/ds4-gamepad-configurator)）：

```text
ds4-gamepad-configurator/
├── index.html                  # 入口壳：侧边栏、主题防白闪脚本、弹窗、安全上下文提示
├── css/style.css               # 全局样式与明暗双主题 CSS 变量（默认深色）
├── docs/                       # 文档清单 manifest.json 与中英双语 Markdown 文档
├── firmware/                   # 在线烧录固件清单与二进制文件
└── js/
    ├── app.js                  # SPA 路由（home / config / flash / docs）与无刷新切语重绘
    ├── i18n/                   # index.js、zh-CN.js、en.js 双语词典
    ├── components/             # sidebar.js（导航/主题/语言）、tabs.js、dialog.js
    ├── pages/                  # home.js、config.js、flash.js、docs.js
    ├── tabs/                   # buttons.js、button_map.js、joystick.js、trigger.js、macro.js
    ├── utils/                  # markdown.js（零依赖安全 GFM 引擎）、button_icons.js
    ├── serial.js / msp.js      # Web Serial + MSP v1 协议栈
    ├── cdc_switch.js           # WebHID Feature 0xF0 免拔插切 CDC
    ├── profile_io.js           # 单套配置 / 全板备份 / 宏片段 JSON 导入导出
    └── webusb.js / protocol.js / flasher.js / format.js  # WebUSB WCH ISP 烧录引擎
```

### 3.2 页面路由与连接隔离

- 切换进入 **`config`（配置）** 或 **`flash`（烧录）** 时，[`js/app.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/app.js) 自动断开现有串口与 WebUSB 连接，避免模式冲突；切入 **`home`（欢迎）** 或 **`docs`（文档）** 则保持连接不断开。
- 切换中英文或明暗主题时，通过 `preserveState: true` 原地重绘 DOM，不断开正在连接的设备；在烧录、配置读写或宏录制期间自动锁定语言切换按钮，防止状态竞争。

### 3.3 文档中心架构（[`js/pages/docs.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/pages/docs.js) + [`js/utils/markdown.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/utils/markdown.js)）

- 从 [`docs/manifest.json`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/docs/manifest.json) 动态读取分类与双语文档条目，支持顶栏分类筛选、二级双栏阅读器（正文 + 右侧粘性 TOC）、正文图片灯箱放大、代码块一键复制及站内 `.md` 相对路径无刷新跳转。

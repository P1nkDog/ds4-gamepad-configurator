# 硬件引脚指南（v0.2.0）

> 版本：v0.2.0 · 最后更新：2026-12-04

本文档汇总 **v0.2.0 正式版 PCB** 的全部核心引脚定义，包括 **26 路按键引脚映射**、**双摇杆 4 轴 ADC 引脚映射**、**金手指触点定义**、**FPC 座子引脚定义** 以及调试/启动控制引脚说明。

---

## 1. 核心源码清单

| 端 | 核心文件 | 职责 |
|---|---|---|
| **固件端** | [`firmware/Driver/input/input.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/input/input.c) / [`input.h`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/input/input.h) | 26 路按键 GPIO 上下拉配置、JTAG 释放（保留 SWD）及硬件读取 |
| **固件端** | [`firmware/Driver/input/input_adc_dma.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/input/input_adc_dma.c) | 双 ADC1+ADC2 规则同步采样（4.33 μs）与 DMA1 通道映射 |
| **固件端** | [`firmware/Driver/joystick/joystick.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/joystick/joystick.c) | 摇杆轴方向取反（LX/RX）、校准与 Q16 满量程映射 |
| **固件端** | [`firmware/Driver/usb/usb_descriptors.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_descriptors.c) | `PB12` 启动模式采样（低电平进 CDC，高电平进 HID） |
| **固件端** | [`firmware/Bsp/board.h`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Bsp/board.h) / [`board_init.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Bsp/board_init.c) | 板级初始化（v0.2.0 无板载用户 LED） |
| **固件端** | [`firmware/Debug/debug.h`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Debug/debug.h) | 调试串口 `USART2_TX = PA2`（115200 8N1） |
| **网页端** | [`js/tabs/button_map.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/tabs/button_map.js) | 26 路物理按键名称、默认映射与实测引脚标注 |

---

## 2. 按键与 MCU 引脚对应表（26 路）

> **电气说明**：除 **`L1`（`PE7`）** 与 **`R1`（`PB10`）** 采用**内部下拉 + 高电平有效**外，其余全部按键均为**内部上拉 + 低电平有效**。

### 2.1 标准 DS4 按键（18 路）

| DS4 功能 | 原理图网络名 | MCU 引脚 | GPIO 模式 | 有效电平 | 备注 |
|---|---|---|---|---|---|
| 十字上（UP） | `UP` | **`PE9`** | 内部上拉 `IPU` | 低 | 方向键 |
| 十字下（DOWN） | `DOWN` | **`PE11`** | 内部上拉 `IPU` | 低 | 方向键 |
| 十字左（LEFT） | `LEFT` | **`PE10`** | 内部上拉 `IPU` | 低 | 方向键 |
| 十字右（RIGHT） | `RIGHT` | **`PE8`** | 内部上拉 `IPU` | 低 | 方向键 |
| △ 三角（North） | `Y` | **`PE15`** | 内部上拉 `IPU` | 低 | 动作键 |
| ○ 圆圈（East） | `B` | **`PE14`** | 内部上拉 `IPU` | 低 | 动作键 |
| × 叉（South） | `A` | **`PE13`** | 内部上拉 `IPU` | 低 | 动作键 |
| □ 方块（West） | `X` | **`PB11`** | 内部上拉 `IPU` | 低 | 动作键 |
| **L1** | `L1` | **`PE7`** | **内部下拉 `IPD`** | **高** | 板上无外部下拉电阻 |
| **R1** | `R1` | **`PB10`** | **内部下拉 `IPD`** | **高** | 板上无外部下拉电阻 |
| L2（数字） | `L2` | **`PB0`** | 内部上拉 `IPU` | 低 | 数字扳机（预留 `ADC_Channel_8`） |
| R2（数字） | `R2` | **`PB1`** | 内部上拉 `IPU` | 低 | 数字扳机（预留 `ADC_Channel_9`） |
| L3（左摇杆按下） | `JS2 S3/S4` | **`PA7`** | 内部上拉 `IPU` | 低 | 左摇杆按压开关 |
| R3（右摇杆按下） | `JS1 S3/S4` | **`PE1`** | 内部上拉 `IPU` | 低 | 右摇杆按压开关 |
| PS / Home | `PS` | **`PE12`** | 内部上拉 `IPU` | 低 | 系统键 |
| Share / Select | `SW2` | **`PB12`** | 内部上拉 `IPU` | 低 | 兼作上电 CDC 模式选择脚 |
| Options / Start | `SW4` | **`PB14`** | 内部上拉 `IPU` | 低 | 系统键 |
| Touchpad 点击 | `SW3` | **`PB13`** | 内部上拉 `IPU` | 低 | 触摸板按压微动 |

### 2.2 扩展按键（8 路，默认禁用）

| 扩展位 | MCU 引脚 | GPIO 模式 | 有效电平 | 备注 |
|---|---|---|---|---|
| `BTN1` | **`PD1`** | 内部上拉 `IPU` | 低 | 默认映射为禁用（`mask = 0`），可在网页重映射或绑定宏 |
| `BTN2` | **`PD2`** | 内部上拉 `IPU` | 低 | 同上 |
| `BTN3` | **`PD3`** | 内部上拉 `IPU` | 低 | 同上 |
| `BTN4` | **`PD4`** | 内部上拉 `IPU` | 低 | 同上 |
| `BTN5` | **`PD5`** | 内部上拉 `IPU` | 低 | 同上（延迟测试时兼作 `D0` 激励探针） |
| `BTN6` | **`PD6`** | 内部上拉 `IPU` | 低 | 同上（延迟测试时兼作 `D1` 窗口探针） |
| `BTN7` | **`PD7`** | 内部上拉 `IPU` | 低 | 同上（延迟测试时兼作 `D2` 锁存探针） |
| `BTN8` | **`PB3`** | 内部上拉 `IPU` | 低 | 原 `JTDO` 已关 JTAG 释放（延迟测试时兼作 `D3` ACK 探针） |

---

## 3. 摇杆与 ADC 引脚对应表（4 轴）

摇杆采用 **ADC1（主）+ ADC2（从）规则同步采样**，每个扫描周期硬件并行完成 2 个 Rank（共 **4.33 μs**），再经 `DMA1_Channel1` 搬运。

| 逻辑轴 | MCU 引脚 | ADC 模块与通道 | DMA Rank | 固件方向处理 |
|---|---|---|---|---|
| **左摇杆 X（LX）** | **`PC4`** | `ADC1` / `ADC_Channel_14` | Rank 1（低 16 位） | **固件取反**（`4095 - raw`） |
| **左摇杆 Y（LY）** | **`PC5`** | `ADC1` / `ADC_Channel_15` | Rank 2（低 16 位） | 直通 |
| **右摇杆 X（RX）** | **`PA6`** | `ADC2` / `ADC_Channel_6` | Rank 1（高 16 位） | **固件取反**（`4095 - raw`） |
| **右摇杆 Y（RY）** | **`PA5`** | `ADC2` / `ADC_Channel_5` | Rank 2（高 16 位） | 直通 |

> 提示：如果在自组或更换第三方 TMR / 霍尔摇杆后发现某轴方向相反，直接在网页配置器「摇杆」页勾选对应轴的 **轴向反转** 即可，无需改线或重编固件。

---

## 4. 主板正反面总览与金手指触点定义

### 4.1 主板正反面实拍

- **主板正面**（含正面金手指触点、`DS5` 摇杆焊盘、底部 `BOOT0` 拨动开关）：

![主板正面](images/主板正面.png)

- **主板背面**（含 `CH32V307VCT6` 主控、左侧 `BTN1~BTN8` 与 `FPC2`、右上 `FPC1` 座子与 `RST` 键、右侧 SWD 与 `BOOT1`）：

![主板背面](images/主板背面.png)

### 4.2 正面金手指触点定义（19 Pin，对接导电胶）

- **正面触点实物图**：

![正面金手指触点实物图](images/正面触点.png)

- **立创 EDA 正面触点截图**：

![正面金手指触点 EDA 截图](images/正面触点eda截图.png)

**上排触点（从左到右，Pin 10 → Pin 1）**：

| Pin | 丝印符号 | 原理图网络名 | MCU 引脚 | 说明 |
|---|---|---|---|---|
| **10** | `G` | `GND` | 地 | 公共地 |
| **9** | `V` | `VCC+3.3V` | 3.3V | 供 `L1` / `R1` 高电平触发使用 |
| **8** | `→` | `RIGHT` | `PE8` | 十字键右（内部上拉，低有效） |
| **7** | `←` | `LEFT` | `PE10` | 十字键左（内部上拉，低有效） |
| **6** | `G` | `GND` | 地 | 公共地 |
| **5** | `×` | `CROSS` | `PE13` | × 叉（内部上拉，低有效） |
| **4** | `▲` | `TRIANGLE` | `PE15` | △ 三角（内部上拉，低有效） |
| **3** | `R1` | `R1` | `PB10` | R1 肩键（**内部下拉，高有效**，与 `V` 导通触发） |
| **2** | `R2` | `R2` | `PB1` | R2 数字扳机（内部上拉，低有效） |
| **1** | `G` | `GND` | 地 | 公共地 |

**下排触点（从左到右，Pin 11 → Pin 19）**：

| Pin | 丝印符号 | 原理图网络名 | MCU 引脚 | 说明 |
|---|---|---|---|---|
| **11** | `L1` | `L1` | `PE7` | L1 肩键（**内部下拉，高有效**，与 `V` 导通触发） |
| **12** | `L2` | `L2` | `PB0` | L2 数字扳机（内部上拉，低有效） |
| **13** | `↑` | `UP` | `PE9` | 十字键上（内部上拉，低有效） |
| **14** | `↓` | `DOWN` | `PE11` | 十字键下（内部上拉，低有效） |
| **15** | `PS` | `PS` | `PE12` | PS / Home 键（内部上拉，低有效） |
| **16** | `●` | `CIRCLE` | `PE14` | ○ 圆圈（内部上拉，低有效） |
| **17** | `G` | `GND` | 地 | 公共地 |
| **18** | `V` | `VCC+3.3V` | 3.3V | 供 `L1` / `R1` 高电平触发使用 |
| **19** | `■` | `SQUARE` | `PB11` | □ 方块（内部上拉，低有效） |

---

## 5. 背面 FPC1 座子引脚定义（16 Pin）

FPC1 座子位于主板背面右上角，与正面金手指触点在 MCU 侧并联（座子下方一排圆点为对应测试触点）。

- **背面 FPC1 座子实物图**：

![背面 FPC1 座子实物图](images/背面fpc座子引脚.png)

- **立创 EDA FPC1 引脚截图**：

![背面 FPC1 座子 EDA 截图](images/背面fpc座子引脚eda截图.png)

**引脚顺序（从左到右，Pin 16 → Pin 1）**：

| Pin | 下方测试点丝印 | 原理图网络名 | MCU 引脚 | GPIO 模式 / 有效电平 |
|---|---|---|---|---|
| **16** | `■` | `SQUARE` | `PB11` | 内部上拉 `IPU` / 低有效 |
| **15** | `R2` | `R2` | `PB1` | 内部上拉 `IPU` / 低有效 |
| **14** | `V` | `VCC+3.3V` | 3.3V | 供 `L1` / `R1` 高电平触发 |
| **13** | `R1` | `R1` | `PB10` | **内部下拉 `IPD` / 高有效** |
| **12** | `▲` | `TRIANGLE` | `PE15` | 内部上拉 `IPU` / 低有效 |
| **11** | `●` | `CIRCLE` | `PE14` | 内部上拉 `IPU` / 低有效 |
| **10** | `×` | `CROSS` | `PE13` | 内部上拉 `IPU` / 低有效 |
| **9** | `PS` | `PS` | `PE12` | 内部上拉 `IPU` / 低有效 |
| **8** | `↓` | `DOWN` | `PE11` | 内部上拉 `IPU` / 低有效 |
| **7** | `←` | `LEFT` | `PE10` | 内部上拉 `IPU` / 低有效 |
| **6** | `↑` | `UP` | `PE9` | 内部上拉 `IPU` / 低有效 |
| **5** | `→` | `RIGHT` | `PE8` | 内部上拉 `IPU` / 低有效 |
| **4** | `L2` | `L2` | `PB0` | 内部上拉 `IPU` / 低有效 |
| **3** | `V` | `VCC+3.3V` | 3.3V | 供 `L1` / `R1` 高电平触发 |
| **2** | `L1` | `L1` | `PE7` | **内部下拉 `IPD` / 高有效** |
| **1** | `G` | `GND` | 地 | 公共地 |

---

## 6. USB、调试与启动控制引脚

| 功能 | MCU 引脚 | 说明 |
|---|---|---|
| **USBHS D- / D+** | `PB6` / `PB7` | 芯片原生高速 USB 2.0 PHY 引脚 |
| **SWDIO / SWCLK** | `PA13` / `PA14` | SWD 烧录与调试接口（已通过 `AFIO_PCFR1.SWJ_CFG = 010` 仅关 JTAG、保留 SWD） |
| **调试串口 TX** | `PA2` | `USART2_TX`（115200 8N1），v0.2.0 未引出排针，需日志时可飞线 |
| **BOOT0 开关** | `BOOT0` | 拨至 `1` 上电进入 WCH ISP Bootloader（WebUSB 烧录）；正常使用拨回 `0` |
| **BOOT1 电阻** | `BOOT1` | 主板右侧 0Ω 电阻，正常使用焊接连接到 `0` 侧 |
| **未连接引脚** | `PA0`、`PB4`、`PB5`、`PA15`、`PC0~PC3`、`PE0`、`PE2~PE6`、`PC10`、`PC12` | v0.2.0 硬件悬空未用 |

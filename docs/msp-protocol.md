# MSP 协议与 CDC 配置指南

> 版本：v0.2.0 · 最后更新：2026-12-04

本文介绍 CH32V307 8kHz DS4 手柄使用的 **MSP v1（MultiWii Serial Protocol v1）** 协议、网页端与固件端的实现方式、单主板进入虚拟 CDC 配置模式的方法，以及如何使用第三方串口工具直接读取主板信息并修改配置。

---

## 1. 核心源码清单

| 端 | 核心文件 | 职责 |
|---|---|---|
| **网页端** | [`js/msp.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/msp.js) | MSP v1 帧编解码、`MspProtocol` 逐字节接收状态机与请求队列 |
| **网页端** | [`js/serial.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/serial.js) | Web Serial API 串口连接封装（115200 波特率、流读写、事件通知） |
| **网页端** | [`js/cdc_switch.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/cdc_switch.js) | WebHID Feature Report `0xF0` 免拔插软切手柄进入 CDC 模式 |
| **网页端** | [`js/pages/config.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/pages/config.js) | 配置页 MSP 读写调度、50 ms/100 ms 轮询与配置组序列化 |
| **固件端** | [`firmware/Driver/msp/msp_protocol.h`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/msp/msp_protocol.h) | MSP 帧常量、19 条命令码、状态码与协议版本定义 |
| **固件端** | [`firmware/Driver/msp/msp_handler.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/msp/msp_handler.c) | MSP 状态机、50 ms 半包超时复位、命令分发与响应构建 |
| **固件端** | [`firmware/Driver/cdc/cdc_driver.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/cdc/cdc_driver.c) | TinyUSB CDC 虚拟串口轮询读取并喂入 `msp_process_byte()` |
| **固件端** | [`firmware/Driver/usb/usb_descriptors.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_descriptors.c) | USB HID / CDC 双模式描述符路由、`PB12` 启动采样与 BKP 软切标志 |
| **固件端** | [`firmware/App/main.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/App/main.c) | 主循环按 `current_mode` 分流至 `HID` 或 `CDC` 模式 |

---

## 2. MSP v1 协议格式与 API

### 2.1 帧格式

```text
请求帧（上位机 → 主板）：'$' 'M' '<' <size:1> <cmd:1> <payload:size> <crc:1>
响应帧（主板 → 上位机）：'$' 'M' '>' <size:1> <cmd:1> <payload:size> <crc:1>
```

- **同步头**：固定为 ASCII `$M<`（`0x24 0x4D 0x3C`）或响应 `$M>`（`0x24 0x4D 0x3E`）。
- **`size`**：`payload` 字节长度（`0 ~ 254`），整帧最大 `260` 字节。
- **`crc`**：从 `size` 开始到 `payload` 末尾所有字节的逐字节异或：`crc = size ^ cmd ^ data[0] ^ ... ^ data[size-1]`。
- **错误响应约定**：固件错误应答同样使用 `>` 方向字节，并将错误码放在 `payload[0]`；网页端 [`msp.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/msp.js) 同时兼容 `!` 与 `>` 方向字节，通过状态码判断成败。
- **半包超时保护**：固件 `msp_poll()` 检测到状态机非空闲且超过 **50 ms** 未收到新字节时自动复位回 `IDLE`，防止断线或重连后首条命令被半包吞掉。

### 2.2 状态码（`MSP_STATUS`）

| 值 | 宏定义 | 含义 |
|---|---|---|
| `0` | `MSP_STATUS_OK` | 成功 |
| `1` | `MSP_STATUS_ERROR` | 通用错误 / 未知命令 / 状态非法 |
| `2` | `MSP_STATUS_INVALID_ID` | 无效配置组 ID |
| `3` | `MSP_STATUS_INVALID_DATA` | 载荷长度或参数范围不合法 |
| `4` | `MSP_STATUS_FLASH_ERROR` | Flash 写入失败 |

### 2.3 MSP API 命令表（共 19 条）

| 命令码 | 名称 | 请求载荷 | 响应载荷 | 说明 |
|---|---|---|---|---|
| `0x01` | `MSP_CMD_API_VERSION` | 无 | `[major, minor]` | 返回 `[0, 2]`（API v0.2） |
| `0x02` | `MSP_CMD_FC_VARIANT` | 无 | ASCII 字符串 | 返回 `"P1NKD-DS4"` |
| `0x03` | `MSP_CMD_FC_VERSION` | 无 | `[major, minor, patch]` | 返回 `[0, 2, 0]`（固件 v0.2.0） |
| `0x04` | `MSP_CMD_REBOOT` | `[0x52]` (`'R'`) | `[status]` | 排空 CDC TX 后软复位回 HID 模式 |
| `0x10` | `MSP_CMD_CONFIG_GET` | `[id]` | `[id, version, data...]` | 读取指定配置组当前内存值 |
| `0x11` | `MSP_CMD_CONFIG_SET` | `[id, data...]` | `[id, status]` | 写入配置组到 RAM（未落盘） |
| `0x12` | `MSP_CMD_CONFIG_SAVE` | 无 | `[status]` | 将所有脏配置组持久化写入 Flash |
| `0x13` | `MSP_CMD_CONFIG_RESET` | `[id]` | `[id, status]` | 恢复指定配置组为默认值（仅 RAM） |
| `0x14` | `MSP_CMD_CONFIG_STATUS` | 无 | `[count, {id, size_lo, size_hi}...]` | 查询所有已注册配置组及其字节长度 |
| `0x15` | `MSP_CMD_JOYSTICK_RAW` | 无 | `[4, raw[4], mapped[4]]` | 4 轴原始与映射值（各 `u16` 小端，共 17 B） |
| `0x16` | `MSP_CMD_CALIB_START` | 无 | `[status]` | 进入摇杆校准并备份快照 |
| `0x17` | `MSP_CMD_CALIB_SAMPLE` | 无 | `[status]` | 采样摇杆中心点 |
| `0x18` | `MSP_CMD_CALIB_TRACK` | 无 | `[status]` | 开始追踪四轴最小/最大极限行程 |
| `0x19` | `MSP_CMD_CALIB_END` | 无 | `[status]` | 校验行程并完成校准 |
| `0x1A` | `MSP_CMD_CALIB_CANCEL` | 无 | `[status]` | 取消校准并回滚快照 |
| `0x1B` | `MSP_CMD_INPUT_SNAPSHOT` | 无 | 16 B 小端快照 | `[buttons:u32][lx,ly,rx,ry:u16][micros:u32]`（宏录制用） |
| `0x1C` | `MSP_CMD_PROFILE_GET` | 无 | 131 B | `[active:1][count:1][shortcut:1][4×32B 名称]` |
| `0x1D` | `MSP_CMD_PROFILE_SWITCH` | `[idx]` (`0..3`) | `[active, status]` | 切换当前激活配置槽位 |
| `0x1E` | `MSP_CMD_JIT_DIAG` | 无 | 28 B 小端诊断 | JIT 锁相与丢帧/Stall 统计快照 |

---

## 3. 网页端如何实现 MSP

1. **串口建立与流读取（[`js/serial.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/serial.js)）**
   - 通过 `navigator.serial.requestPort()` 请求用户选择 CDC 串口，以 `baudRate: 115200` 打开连接。
   - 后台常驻 `readLoop()` 持续读取 `port.readable` 字节流，每收到字节块即回调给 `MspProtocol`。
2. **协议编解码与 FIFO 队列（[`js/msp.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/msp.js)）**
   - `buildFrame(cmd, data)` 自动计算 `size` 与 XOR `crc`，组装 `$M<` 请求帧。
   - `sendRequest(cmd, data, timeout)` 将 `{ cmd, resolve, reject, timer }` 压入 `pending` 队列；`processByte(byte)` 逐字节推进状态机并在校验通过后按匹配 `cmd` 出队兑现 Promise，超时自动清理并报错。
3. **免拔插软切进入 CDC（[`js/cdc_switch.js`](https://github.com/P1nkDog/ds4-gamepad-configurator/blob/main/js/cdc_switch.js)）**
   - 若设备当前处于 DS4 HID 游戏模式，网页先通过 WebHID 匹配第二报告集合（`VID 0x054C / PID 0x09CC / Usage Page 0xFFF0 / Usage 0x40`），发送 Feature Report `0xF0`（载荷开头为 8 字节 `"P1NKCDC!"`），触发固件软重启进入 CDC 模式后，再打开 Web Serial 连接。

---

## 4. 固件端 CDC 实现与单主板进 CDC 模式

### 4.1 固件 CDC 与双模式路由实现

- **USB 描述符路由（[`firmware/Driver/usb/usb_descriptors.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/usb/usb_descriptors.c)）**：
  - 上电初始化 `usb_desc_init()` 决定全局 `current_mode`（`USB_MODE_HID` 或 `USB_MODE_CDC`）。
  - TinyUSB 的 `tud_descriptor_device_cb()` 与 `tud_descriptor_configuration_cb()` 根据 `current_mode` 动态返回 PS4 HID 描述符或 CDC 虚拟串口描述符（CDC 模式使用 `0331:0001`，设备名 `"DS4 Configurator"`）。
- **主循环分流（[`firmware/App/main.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/App/main.c)）**：
  - 每次循环先执行 `tud_task()`；当 `current_mode == USB_MODE_CDC` 时，持续调用 `cdc_process()` 与 `joystick_process()`。
- **串口喂入 MSP 状态机（[`firmware/Driver/cdc/cdc_driver.c`](https://github.com/P1nkDog/8khz-ds4-gamepad-ch32v307/blob/master/firmware/Driver/cdc/cdc_driver.c)）**：
  - `cdc_process()` 先调用 `msp_poll()` 处理 50 ms 半包超时，再循环通过 `tud_cdc_available()` + `tud_cdc_read(&byte, 1)` 读取字节并送入 `msp_process_byte(byte)`。
  - `MSP_CMD_REBOOT` 执行时会先等待软件 TX FIFO 排空并额外留出 30 ms 硬件传输窗口，确保主机收到 ACK 后再执行 `NVIC_SystemReset()`。

### 4.2 单主板如何用按键进入虚拟 CDC 模式

即使没有焊接外壳或 FPC 按键板，单主板也可以直接进入虚拟 CDC 配置模式：

1. 拔掉主板 USB 线，确保主板完全断电。
2. 找到主板上的 **Share / SW2** 按键（对应 MCU 引脚 **`PB12`**，内部上拉、低电平有效）。
3. **按住 Share 按键不放**（或用镊子将 `PB12` 测试触点与 `GND` 短接），同时插入 USB 线连接到电脑，待上电稳定后松开。
4. `usb_desc_init()` 在上电延时 10 ms 后采样 `PB12` 为低电平，即进入 `USB_MODE_CDC`，电脑设备管理器会出现一个 USB 串行设备（COM 口）。

> **补充（软切机制）**：若主板当前已是游戏模式（HID），上位机也可通过 Feature Report `0xF0` 写入 `"P1NKCDC!"`，固件写入备份寄存器 `BKP->DATAR1 = 0x5A5A`、`BKP->DATAR2 = 0xCDC0` 后复位进入 CDC，并在启动后立即清零标志（下次重启自动回到 HID）。

---

## 5. 使用其他串口工具连接主板（读取信息与修改配置）

任何支持 **Hex 收发** 的串口调试助手（如 SSCOM、XCOM、CuteCom）或 Python 脚本均可直接通过 CDC 串口与主板通信。

### 5.1 串口参数

- **波特率**：`115200`（USB CDC 虚拟串口实际跑高速总线，波特率仅作串口打开参数）
- **数据位 / 校验 / 停止位**：`8N1`，无流控

### 5.2 常用命令 Hex 帧示例

1. **查询 API 版本（`0x01`）**
   - 发送（Hex）：`24 4D 3C 00 01 01`（`size=0, cmd=0x01, crc=0x01`）
   - 预期返回：`24 4D 3E 02 01 00 02 00`（`[major=0, minor=2]`）
2. **查询设备类型（`0x02`）**
   - 发送（Hex）：`24 4D 3C 00 02 02`
   - 预期返回载荷为 ASCII `"P1NKD-DS4"`
3. **查询固件版本（`0x03`）**
   - 发送（Hex）：`24 4D 3C 00 03 03`
   - 预期返回：`24 4D 3E 03 03 00 02 00 02`（`[0, 2, 0]`）
4. **读取全局或配置组（`0x10`，以组 ID `3` 回报率为例）**
   - 发送（Hex）：`24 4D 3C 01 10 03 12`（`size=1, cmd=0x10, data=0x03, crc=0x01^0x10^0x03=0x12`）
   - 返回载荷：`[0x03, version, level]`（`level`: `0=250Hz ... 5=8000Hz`）
5. **修改配置组并保存、重启**
   - 修改回报率为 `8000 Hz`（`level=5`）：发送 `24 4D 3C 02 11 03 05 15`（`cmd=0x11, data=[0x03, 0x05]`）
   - 保存到 Flash（`0x12`）：发送 `24 4D 3C 00 12 12`
   - 重启设备回到 HID 模式（`0x04` + `'R'`）：发送 `24 4D 3C 01 04 52 57`

### 5.3 Python `pyserial` 最小示例

```python
import serial

def msp_frame(cmd: int, payload: bytes = b"") -> bytes:
    size = len(payload)
    crc = size ^ cmd
    for b in payload:
        crc ^= b
    return b"$M<" + bytes([size, cmd]) + payload + bytes([crc])

with serial.Serial("COM12", 115200, timeout=0.5) as ser:
    ser.write(msp_frame(0x03))  # 读取固件版本
    print(ser.read(32).hex(" "))
```

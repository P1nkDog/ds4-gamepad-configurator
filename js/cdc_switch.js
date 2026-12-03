/**
 * cdc_switch.js - 网页一键软切手柄至 CDC 配置模式（零改动 USB 描述符方案）
 *
 * 原理：
 *   复用 DS4 原生报告描述符第二集合（Usage Page 0xFFF0 / Usage 0x40）的
 *   Feature Report 0xF0（63 字节载荷），通过 EP0 控制传输发送 8 字节魔术字
 *   "P1NKCDC!"；固件收到后延迟 20ms 写 BKP->DATAR1/DATAR2 并软复位进入
 *   USB_MODE_CDC（启动即清零，下次重启自动回 HID）。
 */

const DS4_AUTH_FILTER = {
    vendorId: 0x054C,
    productId: 0x09CC,
    usagePage: 0xFFF0,
    usage: 0x40,
};

// "P1NKCDC!" ASCII 字节序列
const CDC_SWITCH_MAGIC = [0x50, 0x31, 0x4E, 0x4B, 0x43, 0x44, 0x43, 0x21];
const DS4_FEATURE_REPORT_ID_F0 = 0xF0;
const DS4_FEATURE_F0_PAYLOAD_LEN = 63;

function isMatchingDs4AuthDevice(device) {
    if (!device) return false;
    if (device.vendorId !== DS4_AUTH_FILTER.vendorId ||
        device.productId !== DS4_AUTH_FILTER.productId) {
        return false;
    }
    const cols = Array.isArray(device.collections) ? device.collections : [];
    return cols.some(c => c.usagePage === DS4_AUTH_FILTER.usagePage && c.usage === DS4_AUTH_FILTER.usage);
}

/**
 * 向游戏模式下的手柄发送 Feature Report 0xF0 魔术指令，触发软重启切入 CDC 模式
 * @returns {Promise<boolean>}
 */
export async function switchGamepadToCdc() {
    if (!('hid' in navigator)) {
        throw new Error('当前浏览器不支持 WebHID API，请使用 Chrome 或 Edge 浏览器（需在 https:// 或 localhost 环境下打开）');
    }

    // 优先免弹窗复用已授权设备
    let device = null;
    try {
        const granted = await navigator.hid.getDevices();
        device = granted.find(isMatchingDs4AuthDevice) || null;
    } catch (e) {
        device = null;
    }

    if (!device) {
        const devices = await navigator.hid.requestDevice({
            filters: [DS4_AUTH_FILTER],
        });
        if (!devices || devices.length === 0) {
            throw new DOMException('用户取消选择手柄设备', 'NotFoundError');
        }
        device = devices[0];
    }

    const wasOpened = device.opened;
    try {
        if (!wasOpened) {
            await device.open();
        }
        const payload = new Uint8Array(DS4_FEATURE_F0_PAYLOAD_LEN);
        payload.set(CDC_SWITCH_MAGIC, 0);
        await device.sendFeatureReport(DS4_FEATURE_REPORT_ID_F0, payload);
        return true;
    } finally {
        if (device.opened) {
            try {
                await device.close();
            } catch (e) {}
        }
    }
}

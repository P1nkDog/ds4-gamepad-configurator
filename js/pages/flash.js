/**
 * flash.js - 固件烧录页面
 *
 * 连接方式（WCH ISP，参考 wchisp-web/test-site/main.js）：
 * - 统一使用 WebUSB 直接 USB 通信，WCH ISP 设备（USB ID 4348 55E0）
 *
 * 烧录流程：识别芯片 → (解除保护) → 擦除 → 写入 → 校验 → 重置
 */

import { renderTabBar, setActiveTab } from '../components/tabs.js';
import { showConfirm, showMessage } from '../components/dialog.js';
import { parseFirmware, readFirmwareFile } from '../format.js';

const APP_VERSION = 'v0.1.0';
const WCH_ISP_VENDOR_IDS = [0x4348, 0x1a86];
const WCH_ISP_PRODUCT_ID = 0x55e0;
const ALLOWED_FIRMWARE_EXTS = ['.bin', '.hex', '.ihex', '.elf'];

// 在线烧录：只读站点 firmware/ 目录下的固件清单（同源，无 CORS）
// 固件由 tools/sync_firmware.py 从 GitHub Release 同步进来，页面不直接访问 GitHub
const FIRMWARE_DIR = 'firmware';
const MANIFEST_URL = `${FIRMWARE_DIR}/manifest.json`;

// 刷新按钮图标（细线旋转箭头）
const REFRESH_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polyline points="21 4 21 9.5 15.5 9.5"></polyline>
    <path d="M18.9 15a7.5 7.5 0 1 1-1.77-7.8L21 9.5"></path>
</svg>`;

let containerRef = null;
let connected = false;
let isBusy = false;
let hasPairedUsbDevice = false;
let flasher = null;
let chipInfo = null;
let currentFlashTab = 'online';
let firmwareCache = null;          // 固件清单数组（来自 firmware/manifest.json）
let selectedFirmwareFile = null;   // 当前选中的在线固件文件名
let selectedLocalFile = null;      // 当前选中的本地固件 File（跨 Tab 保持）
let selectedLocalMeta = null;      // 解析后的本地固件元数据 { image, error }

// 日志（跨渲染保留）
const logLines = [];

//--------------------------------------------------------------------+
// 日志与进度
//--------------------------------------------------------------------+
function appendLog(message, isError = false) {
    const time = new Date().toLocaleTimeString();
    logLines.push({ time, message, isError });
    renderLog();
}

async function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (!ok) throw new Error('浏览器不支持自动复制');
}

function buildLogSectionHtml() {
    return `
        <div class="log-panel">
            <div class="log-toolbar">
                <span class="log-toolbar-title">运行日志 <span class="log-count" id="flash-log-count">${logLines.length} 条</span></span>
                <div class="log-toolbar-actions">
                    <button type="button" class="btn-ghost btn-log-tool" id="btn-log-copy">复制日志</button>
                    <button type="button" class="btn-ghost btn-log-tool" id="btn-log-clear">清空日志</button>
                </div>
            </div>
            <div class="log-area" id="flash-log"></div>
        </div>
    `;
}

function bindLogToolbar() {
    const copyBtn = document.getElementById('btn-log-copy');
    if (copyBtn) {
        copyBtn.addEventListener('click', async () => {
            if (!logLines.length) return;
            const text = logLines.map((line) => `[${line.time}] ${line.message}`).join('\n');
            try {
                await copyTextToClipboard(text);
                copyBtn.textContent = '已复制';
                setTimeout(() => {
                    const btn = document.getElementById('btn-log-copy');
                    if (btn) btn.textContent = '复制日志';
                }, 1500);
            } catch (err) {
                await showMessage('复制失败', err && err.message ? err.message : String(err));
            }
        });
    }

    const clearBtn = document.getElementById('btn-log-clear');
    if (clearBtn) {
        clearBtn.addEventListener('click', () => {
            logLines.length = 0;
            renderLog();
        });
    }
}

function renderLog() {
    const area = document.getElementById('flash-log');
    const countEl = document.getElementById('flash-log-count');
    const copyBtn = document.getElementById('btn-log-copy');
    const clearBtn = document.getElementById('btn-log-clear');

    if (countEl) countEl.textContent = `${logLines.length} 条`;
    if (copyBtn) copyBtn.disabled = logLines.length === 0;
    if (clearBtn) clearBtn.disabled = logLines.length === 0;

    if (!area) return;
    area.innerHTML = '';
    for (const line of logLines) {
        const entry = document.createElement('div');
        entry.className = `log-entry ${line.isError ? 'log-err' : 'log-info'}`;
        entry.textContent = `[${line.time}] ${line.message}`;
        area.appendChild(entry);
    }
    area.scrollTop = area.scrollHeight;
}

let lastPhase = '';
let lastMilestone = -1;
function onProgress(event) {
    const total = event.total || 0;
    const done = event.done || 0;
    const pct = total > 0 ? (done / total) * 100 : 0;
    const pctStr = pct.toFixed(1);
    const where = typeof event.address === 'number' ? ` @0x${event.address.toString(16)}` : '';

    // 更新进度条与状态（每个块实时更新）
    const progressBar = document.getElementById('flash-progress');
    if (progressBar) progressBar.style.width = `${pctStr}%`;

    const statusEl = document.getElementById('flash-status');
    if (statusEl) {
        statusEl.textContent = `状态: ${event.phase} ${done}/${total} (${pctStr}%)`;
    }

    // 阶段切换时重置里程碑，让每个阶段都从 0% 重新计数
    if (event.phase !== lastPhase) {
        lastPhase = event.phase;
        lastMilestone = -1;
    }

    // 每 5% 记一条日志（兼顾详细与可读性）
    const milestone = Math.floor(pct / 5);
    if (milestone > lastMilestone) {
        lastMilestone = milestone;
        appendLog(`${event.phase} ${done}/${total} (${pctStr}%)${where}${event.message ? ` ${event.message}` : ''}`);
    }
}

//--------------------------------------------------------------------+
// 连接 / 一键重连 / 断开
//--------------------------------------------------------------------+
async function probePairedUsbDevice() {
    let found = false;
    try {
        if (navigator.usb && typeof navigator.usb.getDevices === 'function') {
            const devices = await navigator.usb.getDevices();
            found = devices.some(
                (d) => WCH_ISP_VENDOR_IDS.includes(d.vendorId) && d.productId === WCH_ISP_PRODUCT_ID
            );
        }
    } catch (e) {
        found = false;
    }

    hasPairedUsbDevice = found;
    if (!connected) {
        const reconnectBtn = document.getElementById('flash-btn-reconnect');
        if (reconnectBtn) reconnectBtn.hidden = !hasPairedUsbDevice;
    }
    return found;
}

async function handleConnect() {
    const btn = document.getElementById('flash-btn-connect');
    const reconnectBtn = document.getElementById('flash-btn-reconnect');
    try {
        if (btn) { btn.disabled = true; btn.textContent = '连接中...'; }
        if (reconnectBtn) reconnectBtn.disabled = true;

        // 统一使用 WebUSB 连接，不再询问连接方式
        const { WchIspFlasher } = await import('../flasher.js');
        const { WebUsbTransport } = await import('../webusb.js');

        const transport = await WebUsbTransport.request();

        flasher = new WchIspFlasher(transport);
        flasher.onLog = appendLog;
        flasher.onProgress = onProgress;

        chipInfo = await flasher.connect();
        logChipDiagnostics(chipInfo);
        connected = true;
        currentFlashTab = 'online';
    } catch (err) {
        if (err && err.name === 'NotFoundError') {
            // 用户取消选择设备
            return;
        }
        if (flasher) {
            try { await flasher.close(); } catch (e) {}
        }
        flasher = null;
        connected = false;
        chipInfo = null;
        await showMessage('连接失败', err && err.message ? err.message : String(err));
    } finally {
        rerenderIfActive();
    }
}

async function handleReconnect() {
    const reconnectBtn = document.getElementById('flash-btn-reconnect');
    const connectBtn = document.getElementById('flash-btn-connect');
    try {
        if (reconnectBtn) { reconnectBtn.disabled = true; reconnectBtn.textContent = '重连中...'; }
        if (connectBtn) connectBtn.disabled = true;

        const { WchIspFlasher } = await import('../flasher.js');
        const { WebUsbTransport } = await import('../webusb.js');

        const transports = await WebUsbTransport.openPaired();
        if (!transports.length) {
            throw new Error('未检测到已授权的 WCH ISP 设备，请确认设备已插入或点击「连接」重新选择');
        }

        const [transport, ...extras] = transports;
        for (const extra of extras) {
            try { await extra.close(); } catch (e) {}
        }

        flasher = new WchIspFlasher(transport);
        flasher.onLog = appendLog;
        flasher.onProgress = onProgress;

        chipInfo = await flasher.connect();
        logChipDiagnostics(chipInfo);
        connected = true;
        currentFlashTab = 'online';
    } catch (err) {
        if (flasher) {
            try { await flasher.close(); } catch (e) {}
        }
        flasher = null;
        connected = false;
        chipInfo = null;
        await showMessage('一键重连失败', err && err.message ? err.message : String(err));
        await probePairedUsbDevice();
    } finally {
        rerenderIfActive();
    }
}

//--------------------------------------------------------------------+
// 全局操作互斥锁（防止并发 WebUSB 传输冲突）
//--------------------------------------------------------------------+
const BUSY_CONTROL_IDS = [
    'btn-flash',
    'btn-verify',
    'flash-btn-disconnect',
    'btn-erase-all',
    'btn-unprotect',
    'btn-reset-config',
    'btn-reset-chip',
    'btn-gh-refresh',
    'firmware-file',
];

function syncBusyControls() {
    for (const id of BUSY_CONTROL_IDS) {
        const el = document.getElementById(id);
        if (el) el.disabled = isBusy;
    }
}

function setBusy(busy) {
    isBusy = Boolean(busy);
    syncBusyControls();
}

async function handleDisconnect() {
    if (isBusy) return;
    connected = false;
    if (flasher) {
        try { await flasher.close(); } catch (e) {}
    }
    flasher = null;
    chipInfo = null;
    rerenderIfActive();
}

//--------------------------------------------------------------------+
// 固件校验与本地文件选择（支持拖拽与 Tab 切换持久化）
//--------------------------------------------------------------------+
function isAllowedFirmwareFile(file) {
    if (!file || !file.name) return false;
    const lower = file.name.toLowerCase();
    return ALLOWED_FIRMWARE_EXTS.some((ext) => lower.endsWith(ext));
}

function validateFirmwareImage(image) {
    if (!image || !image.data || image.data.length === 0) {
        return { ok: false, reason: '固件镜像为空（0 字节），已拦截写入/校验操作。' };
    }
    const baseAddress = image.baseAddress || 0;
    if (baseAddress !== 0) {
        return {
            ok: false,
            reason: `固件基地址为 0x${baseAddress.toString(16)}，仅支持从地址 0x0 开始的固件，已拦截写入/校验操作。`,
        };
    }
    const flashSize = chipInfo?.chip?.flashSize || 0;
    if (flashSize > 0 && image.data.length > flashSize) {
        return {
            ok: false,
            reason: `固件镜像体积（${formatBytes(image.data.length)}）超出芯片 Flash 容量（${formatBytes(flashSize)}），已拦截写入/校验操作。`,
        };
    }
    return { ok: true, reason: '' };
}

async function selectLocalFile(file) {
    if (!file) {
        selectedLocalFile = null;
        selectedLocalMeta = null;
        renderLocalFileCard();
        return;
    }

    if (!isAllowedFirmwareFile(file)) {
        selectedLocalFile = null;
        selectedLocalMeta = {
            image: null,
            error: `不支持的文件格式（${file.name}），请选择 .bin / .hex / .elf 固件文件`,
        };
        renderLocalFileCard();
        return;
    }

    selectedLocalFile = file;
    try {
        const image = await readFirmwareFile(file);
        selectedLocalMeta = { image, error: '' };
    } catch (err) {
        selectedLocalMeta = {
            image: null,
            error: `固件解析失败：${err && err.message ? err.message : String(err)}`,
        };
    }
    renderLocalFileCard();
}

//--------------------------------------------------------------------+
// 烧录
//--------------------------------------------------------------------+
async function handleFlash() {
    if (isBusy) return;
    if (!connected || !flasher) {
        await showMessage('提示', '请先连接设备');
        return;
    }

    if (currentFlashTab === 'online') {
        await handleOnlineFlash();
        return;
    }

    if (!selectedLocalFile) {
        await showMessage('提示', '请先选择或拖入固件文件');
        return;
    }

    if (selectedLocalMeta?.error || !selectedLocalMeta?.image) {
        await showMessage('固件无法烧录', selectedLocalMeta?.error || '固件尚未解析完成，请重新选择文件');
        return;
    }

    const check = validateFirmwareImage(selectedLocalMeta.image);
    if (!check.ok) {
        appendLog(`烧录拦截: ${check.reason}`, true);
        await showMessage('固件体积/地址拦截', check.reason);
        return;
    }

    const options = readFlashOptions();

    const flashBtn = document.getElementById('btn-flash');
    const statusEl = document.getElementById('flash-status');

    let finishedOk = false;
    setBusy(true);
    try {
        if (flashBtn) flashBtn.textContent = '烧录中...';
        if (statusEl) statusEl.textContent = '状态: 烧录中';

        lastPhase = '';
        lastMilestone = -1;
        await flasher.flash(selectedLocalMeta.image, options);

        if (statusEl) statusEl.textContent = '状态: 烧录完成';
        appendLog('烧录完成');
        await showMessage('烧录完成', '固件烧录成功，设备已重置。');
        finishedOk = true;
    } catch (err) {
        if (statusEl) statusEl.textContent = '状态: 烧录失败';
        appendLog(`烧录失败: ${err.message}`, true);
        await showMessage('烧录失败', err.message || String(err));
    } finally {
        setBusy(false);
        if (flashBtn) flashBtn.textContent = '烧录';
    }

    // 烧录完成后断开连接
    if (finishedOk) {
        await handleDisconnect();
    }
}

//--------------------------------------------------------------------+
// 独立固件校验（不擦除、不改写、不重启、不断开连接）
//--------------------------------------------------------------------+
async function handleVerify() {
    if (isBusy) return;
    if (!connected || !flasher) {
        await showMessage('提示', '请先连接设备');
        return;
    }

    if (currentFlashTab === 'online') {
        await handleOnlineVerify();
        return;
    }

    if (!selectedLocalFile) {
        await showMessage('提示', '请先选择或拖入固件文件');
        return;
    }

    if (selectedLocalMeta?.error || !selectedLocalMeta?.image) {
        await showMessage('固件无法校验', selectedLocalMeta?.error || '固件尚未解析完成，请重新选择文件');
        return;
    }

    const check = validateFirmwareImage(selectedLocalMeta.image);
    if (!check.ok) {
        appendLog(`校验拦截: ${check.reason}`, true);
        await showMessage('固件体积/地址拦截', check.reason);
        return;
    }

    const verifyBtn = document.getElementById('btn-verify');
    const statusEl = document.getElementById('flash-status');

    setBusy(true);
    try {
        if (verifyBtn) verifyBtn.textContent = '校验中...';
        if (statusEl) statusEl.textContent = '状态: 校验中';

        lastPhase = '';
        lastMilestone = -1;
        await flasher.verifyFirmware(selectedLocalMeta.image);

        if (statusEl) statusEl.textContent = '状态: 校验一致';
        appendLog('固件校验一致');
        await showMessage('固件校验一致', '芯片内固件与所选本地镜像完全一致。');
    } catch (err) {
        if (statusEl) statusEl.textContent = '状态: 校验失败';
        appendLog(`校验失败: ${err.message || err}`, true);
        await showMessage('固件校验失败', err && err.message ? err.message : String(err));
    } finally {
        setBusy(false);
        if (verifyBtn) verifyBtn.textContent = '仅校验';
    }
}

async function handleOnlineVerify() {
    const statusEl = document.getElementById('flash-status');
    const verifyBtn = document.getElementById('btn-verify');

    if (!firmwareCache || !firmwareCache.length) {
        await showMessage('提示', '暂无可用固件，请稍后点「刷新固件」重试');
        return;
    }

    if (!selectedFirmwareFile) {
        await showMessage('提示', '请先选择一个固件版本');
        return;
    }
    const fw = firmwareCache.find((f) => f.fileName === selectedFirmwareFile);
    if (!fw) {
        await showMessage('提示', '版本信息已失效，请点「刷新固件」重试');
        return;
    }

    setBusy(true);
    try {
        if (verifyBtn) verifyBtn.textContent = '校验中...';
        if (statusEl) statusEl.textContent = `状态: 读取 ${fw.tag} 固件`;

        const bytes = await downloadFirmware(fw);
        appendLog(`固件就绪: ${fw.fileName}（${formatBytes(bytes.length)}）`);

        const image = parseFirmware(bytes, fw.fileName);
        appendLog(`解析格式: ${image.format}，基地址 0x${(image.baseAddress || 0).toString(16)}，镜像体积 ${formatBytes(image.data.length)}`);

        const check = validateFirmwareImage(image);
        if (!check.ok) {
            appendLog(`校验拦截: ${check.reason}`, true);
            if (statusEl) statusEl.textContent = '状态: 固件校验拦截';
            await showMessage('固件体积/地址拦截', check.reason);
            return;
        }

        if (statusEl) statusEl.textContent = '状态: 校验中';
        lastPhase = '';
        lastMilestone = -1;
        await flasher.verifyFirmware(image);

        if (statusEl) statusEl.textContent = '状态: 校验一致';
        appendLog(`固件校验一致: ${fw.tag}`);
        await showMessage('固件校验一致', `芯片内固件与在线版本 ${fw.tag} 完全一致。`);
    } catch (err) {
        if (statusEl) statusEl.textContent = '状态: 校验失败';
        appendLog(`校验失败: ${err.message || err}`, true);
        await showMessage('固件校验失败', err && err.message ? err.message : String(err));
    } finally {
        setBusy(false);
        if (verifyBtn) verifyBtn.textContent = '仅校验';
    }
}

function getOptionChecked(id, fallback) {
    const el = document.getElementById(id);
    if (!el) return fallback;
    return el.checked;
}

//--------------------------------------------------------------------+
// 设备维护操作（全片擦除等，本地/在线页签均可访问）
//--------------------------------------------------------------------+
function buildDeviceOpsHtml() {
    return `
        <div class="device-ops-card">
            <div class="device-ops-head">
                <span class="device-ops-title">设备维护操作</span>
                <span class="device-ops-hint">直接作用于当前已连接芯片</span>
            </div>
            <div class="device-ops-actions">
                <button type="button" class="btn btn-danger-outline" id="btn-erase-all">全片擦除</button>
                <button type="button" class="btn btn-warning-outline" id="btn-unprotect">解除保护</button>
                <button type="button" class="btn" id="btn-reset-config">重置配置</button>
                <button type="button" class="btn" id="btn-reset-chip">重启设备</button>
            </div>
        </div>
    `;
}

function bindDeviceOps() {
    const eraseBtn = document.getElementById('btn-erase-all');
    if (eraseBtn) eraseBtn.addEventListener('click', handleEraseAll);

    const unprotectBtn = document.getElementById('btn-unprotect');
    if (unprotectBtn) unprotectBtn.addEventListener('click', handleUnprotect);

    const resetConfigBtn = document.getElementById('btn-reset-config');
    if (resetConfigBtn) resetConfigBtn.addEventListener('click', handleResetConfig);

    const resetChipBtn = document.getElementById('btn-reset-chip');
    if (resetChipBtn) resetChipBtn.addEventListener('click', handleResetChip);

    syncBusyControls();
}

async function handleEraseAll() {
    if (isBusy) return;
    if (!connected || !flasher) {
        await showMessage('提示', '请先连接设备');
        return;
    }

    const flashSize = chipInfo?.chip?.flashSize || 0;
    if (flashSize <= 0) {
        await showMessage('无法执行全片擦除', '当前芯片未提供有效的 Flash 容量信息，无法执行全片擦除。');
        return;
    }

    const confirmed = await showConfirm(
        '确认全片擦除',
        `将擦除整片 Code Flash（${formatBytes(flashSize)}）。\n\n警告：原有固件及保存的手柄配置、摇杆校准数据将被彻底清空且无法恢复，确认继续吗？`
    );
    if (!confirmed) return;

    const eraseBtn = document.getElementById('btn-erase-all');
    const statusEl = document.getElementById('flash-status');

    setBusy(true);
    try {
        if (eraseBtn) eraseBtn.textContent = '擦除中...';
        if (statusEl) statusEl.textContent = '状态: 全片擦除中';

        lastPhase = '';
        lastMilestone = -1;
        const sectors = await flasher.eraseCode(flashSize, 'bytes');

        if (statusEl) statusEl.textContent = '状态: 全片擦除完成';
        appendLog(`全片擦除完成（${sectors} 个扇区，${formatBytes(flashSize)}）`);
        await showMessage('全片擦除完成', `已擦除整片 Code Flash（${sectors} 个扇区，${formatBytes(flashSize)}），设备仍保持连接，可直接烧录新固件。`);
    } catch (err) {
        if (statusEl) statusEl.textContent = '状态: 擦除失败';
        appendLog(`全片擦除失败: ${err.message || err}`, true);
        await showMessage('全片擦除失败', err && err.message ? err.message : String(err));
    } finally {
        setBusy(false);
        if (eraseBtn) eraseBtn.textContent = '全片擦除';
    }
}

async function handleUnprotect() {
    if (isBusy) return;
    if (!connected || !flasher) {
        await showMessage('提示', '请先连接设备');
        return;
    }

    const confirmed = await showConfirm(
        '确认解除代码读保护',
        '将向芯片写入解除读保护（RDPR / WPR）选项字节。\n\n注意：解除保护后芯片将自动重启并断开当前连接，确认继续吗？'
    );
    if (!confirmed) return;

    const btn = document.getElementById('btn-unprotect');
    const statusEl = document.getElementById('flash-status');
    let ok = false;

    setBusy(true);
    try {
        if (btn) btn.textContent = '解除中...';
        if (statusEl) statusEl.textContent = '状态: 解除保护中';

        lastPhase = '';
        lastMilestone = -1;
        await flasher.unprotect(true);

        if (statusEl) statusEl.textContent = '状态: 已解除保护';
        appendLog('已解除代码读保护，设备正在重启');
        ok = true;
    } catch (err) {
        if (statusEl) statusEl.textContent = '状态: 解除保护失败';
        appendLog(`解除保护失败: ${err.message || err}`, true);
        await showMessage('解除保护失败', err && err.message ? err.message : String(err));
    } finally {
        setBusy(false);
        if (btn) btn.textContent = '解除保护';
    }

    if (ok) {
        await handleDisconnect();
        await showMessage('解除保护完成', '芯片代码读保护已解除并自动重启，如需继续烧录请重新连接。');
    }
}

async function handleResetConfig() {
    if (isBusy) return;
    if (!connected || !flasher) {
        await showMessage('提示', '请先连接设备');
        return;
    }

    const confirmed = await showConfirm(
        '确认重置配置（选项字节）',
        '将把芯片选项字节恢复为出厂默认值，并在完成后重新读取刷新芯片硬件状态，确认继续吗？'
    );
    if (!confirmed) return;

    const btn = document.getElementById('btn-reset-config');
    const statusEl = document.getElementById('flash-status');

    setBusy(true);
    try {
        if (btn) btn.textContent = '重置中...';
        if (statusEl) statusEl.textContent = '状态: 重置选项字节中';

        await flasher.resetConfig();
        appendLog('选项字节已恢复出厂默认值，正在重新读取配置...');

        chipInfo = await flasher.connect();
        logChipDiagnostics(chipInfo, '重置配置后芯片诊断信息');
        appendLog('芯片配置已刷新');
        if (statusEl) statusEl.textContent = '状态: 配置已重置';
        rerenderIfActive();
        await showMessage('重置配置完成', '选项字节已恢复为芯片出厂默认值，硬件状态已同步刷新。');
    } catch (err) {
        if (statusEl) statusEl.textContent = '状态: 重置配置失败';
        appendLog(`重置配置失败: ${err.message || err}`, true);
        await showMessage('重置配置失败', err && err.message ? err.message : String(err));
    } finally {
        setBusy(false);
        const curBtn = document.getElementById('btn-reset-config');
        if (curBtn) curBtn.textContent = '重置配置';
    }
}

async function handleResetChip() {
    if (isBusy) return;
    if (!connected || !flasher) {
        await showMessage('提示', '请先连接设备');
        return;
    }

    const btn = document.getElementById('btn-reset-chip');
    const statusEl = document.getElementById('flash-status');
    let ok = false;

    setBusy(true);
    try {
        if (btn) btn.textContent = '重启中...';
        if (statusEl) statusEl.textContent = '状态: 正在重启设备';

        lastPhase = '';
        lastMilestone = -1;
        await flasher.reset(1);

        appendLog('已发送重启指令，设备正在退出 Bootloader');
        ok = true;
    } catch (err) {
        if (statusEl) statusEl.textContent = '状态: 重启失败';
        appendLog(`重启设备失败: ${err.message || err}`, true);
        await showMessage('重启设备失败', err && err.message ? err.message : String(err));
    } finally {
        setBusy(false);
        if (btn) btn.textContent = '重启设备';
    }

    if (ok) {
        await handleDisconnect();
    }
}

//--------------------------------------------------------------------+
// 渲染
//--------------------------------------------------------------------+
function rerenderIfActive() {
    if (containerRef && containerRef.isConnected) {
        renderFlashPage(containerRef);
    }
}

export function renderFlashPage(container) {
    containerRef = container;
    container.innerHTML = '';

    const page = document.createElement('div');
    page.className = 'content-area flash-page';
    container.appendChild(page);

    // Tab 栏
    const tabs = connected
        ? [
            { key: 'online', label: '在线烧录' },
            { key: 'local', label: '本地烧录' },
        ]
        : [];

    const rightHtml = connected
        ? '<button class="btn-disconnect" id="flash-btn-disconnect">断开连接</button>'
        : `<div class="connect-actions">
            <button class="btn-connect-secondary" id="flash-btn-reconnect"${hasPairedUsbDevice ? '' : ' hidden'}>一键重连</button>
            <button class="btn-connect" id="flash-btn-connect">连接</button>
        </div>`;

    const bar = renderTabBar(tabs, currentFlashTab, (key) => {
        currentFlashTab = key;
        setActiveTab(bar, key);
        renderContent(contentEl);
    }, rightHtml);
    page.appendChild(bar);

    // 内容区
    const contentEl = document.createElement('div');
    contentEl.className = 'flash-content';
    page.appendChild(contentEl);

    // 底部芯片详情与选项字节状态条（已连接时紧贴底边栏上方）
    if (connected && chipInfo) {
        page.appendChild(buildChipDetailStrip());
    }

    // 底边栏
    const statusBar = buildStatusBar();
    page.appendChild(statusBar);

    // 事件绑定
    const connectBtn = document.getElementById('flash-btn-connect');
    if (connectBtn) connectBtn.addEventListener('click', handleConnect);

    const reconnectBtn = document.getElementById('flash-btn-reconnect');
    if (reconnectBtn) reconnectBtn.addEventListener('click', handleReconnect);

    const disconnectBtn = document.getElementById('flash-btn-disconnect');
    if (disconnectBtn) disconnectBtn.addEventListener('click', handleDisconnect);

    if (!connected) {
        probePairedUsbDevice();
    }

    renderContent(contentEl);
}

function renderContent(contentEl) {
    if (!connected) {
        renderFlashGuide(contentEl);
        return;
    }

    if (currentFlashTab === 'online') {
        renderOnlineTab(contentEl);
    } else {
        renderLocalTab(contentEl);
    }
}

/**
 * 未连接状态：固件烧录指南
 */
function renderFlashGuide(contentEl) {
    contentEl.innerHTML = `
        <div class="guide-card">
            <h3>固件烧录指南</h3>
            <p class="guide-intro">固件烧录前需要为芯片更改驱动以连接浏览器。</p>
            <ol class="guide-steps">
                <li>
                    <div class="step-title">将主板底下的 <b>BOOT1</b> 开关拨到 <b>1</b></div>
                </li>
                <li>
                    <div class="step-title">用 USB 线连接到电脑</div>
                </li>
                <li>
                    <div class="step-title">下载并安装 <a href="https://zadig.akeo.ie/" target="_blank" rel="noopener noreferrer">Zadig</a></div>
                </li>
                <li>
                    <div class="step-title">双击打开 Zadig</div>
                    <figure class="guide-figure">
                        <img src="images/guide/zadig-1-open.png" alt="Zadig 主界面" loading="lazy">
                    </figure>
                </li>
                <li>
                    <div class="step-title">点击 <b>Options</b>，再点击 <b>List All Devices</b></div>
                    <figure class="guide-figure">
                        <img src="images/guide/zadig-2-list-all-devices.png" alt="Options 菜单中点击 List All Devices" loading="lazy">
                    </figure>
                </li>
                <li>
                    <div class="step-title">在设备选择框里面找到一个 USB ID 为 <b>4348 55E0</b> 的一个设备，为其安装 <b>WinUSB</b> 驱动</div>
                    <figure class="guide-figure">
                        <img src="images/guide/zadig-3-install-driver.png" alt="选中 USB ID 4348 55E0 的设备并安装 WinUSB 驱动" loading="lazy">
                    </figure>
                </li>
                <li>
                    <div class="step-title">等待其安装完成</div>
                    <figure class="guide-figure">
                        <img src="images/guide/zadig-4-installed.png" alt="驱动安装完成提示" loading="lazy">
                    </figure>
                </li>
                <li>
                    <div class="step-title">回到网页，点击右上角的连接按钮，在右上角的框框里面选择“来自 WinChipHead 的未知设备”，然后点击连接</div>
                    <figure class="guide-figure">
                        <img src="images/guide/zadig-5-webusb-connect.png" alt="浏览器设备选择框中选择 WinChipHead 设备" loading="lazy">
                    </figure>
                </li>
                <li>
                    <div class="step-title">即可连接上设备进行烧录</div>
                </li>
            </ol>
            <div class="guide-note">
                <b>烧录完成后，请把 BOOT1 拨回 0 再重新上电，设备才会以新固件正常启动。</b>
            </div>
        </div>
    `;
}

/**
 * 本地烧录
 */
function renderLocalTab(contentEl) {
    contentEl.innerHTML = `
        <div class="section-card">
            <h3>本地烧录</h3>
            <div class="file-input-wrapper">
                <input type="file" id="firmware-file" accept=".bin,.hex,.elf">
                <label for="firmware-file" class="file-input-label">选择文件</label>
            </div>
            <div class="local-file-card" id="local-file-card">
                <div class="release-hint">未选择文件（将 .bin / .hex / .elf 固件拖到此处，或点击上方「选择文件」）</div>
            </div>
            <div class="flash-options">
                <label class="flash-option"><input type="checkbox" id="opt-erase" checked><span>擦除</span></label>
                <label class="flash-option"><input type="checkbox" id="opt-verify" checked><span>校验</span></label>
                <label class="flash-option"><input type="checkbox" id="opt-reset" checked><span>重置</span></label>
                <label class="flash-option"><input type="checkbox" id="opt-unprotect"><span>解除保护</span></label>
            </div>
            <div class="status-line" id="flash-status">状态: 就绪</div>
            <div class="progress-track"><div class="progress-bar" id="flash-progress"></div></div>
        </div>
        ${buildDeviceOpsHtml()}
        ${buildLogSectionHtml()}
    `;

    const fileInput = document.getElementById('firmware-file');
    fileInput.addEventListener('change', () => {
        if (fileInput.files && fileInput.files[0]) {
            selectLocalFile(fileInput.files[0]);
        }
    });

    const dropZone = document.getElementById('local-file-card');
    if (dropZone) {
        let dragDepth = 0;
        dropZone.addEventListener('dragenter', (e) => {
            e.preventDefault();
            dragDepth += 1;
            dropZone.classList.add('is-dragover');
        });
        dropZone.addEventListener('dragover', (e) => {
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        });
        dropZone.addEventListener('dragleave', (e) => {
            e.preventDefault();
            dragDepth = Math.max(0, dragDepth - 1);
            if (dragDepth === 0) dropZone.classList.remove('is-dragover');
        });
        dropZone.addEventListener('drop', (e) => {
            e.preventDefault();
            dragDepth = 0;
            dropZone.classList.remove('is-dragover');
            const dropped = e.dataTransfer?.files?.[0];
            if (dropped) {
                selectLocalFile(dropped);
            }
        });
    }

    renderLocalFileCard();
    bindDeviceOps();
    bindLogToolbar();
    renderLog();
}

/**
 * 本地烧录：把已选文件渲染成与在线烧录一致的固件卡片（附镜像体积占比与越界告警）
 */
function renderLocalFileCard() {
    const box = document.getElementById('local-file-card');
    if (!box) return;

    if (!selectedLocalFile && selectedLocalMeta?.error) {
        box.innerHTML = `<div class="release-hint release-hint-error">${escapeHtml(selectedLocalMeta.error)}</div>`;
        return;
    }

    if (!selectedLocalFile) {
        box.innerHTML = '<div class="release-hint">未选择文件（将 .bin / .hex / .elf 固件拖到此处，或点击上方「选择文件」）</div>';
        return;
    }

    const file = selectedLocalFile;
    const image = selectedLocalMeta?.image || null;
    const parseErr = selectedLocalMeta?.error || '';
    const flashSize = chipInfo?.chip?.flashSize || 0;

    const fw = {
        tag: parseTagFromFileName(file.name),
        name: '',
        publishedAt: formatFileDate(file.lastModified),
        fileName: file.name,
        size: file.size,
        prerelease: false,
    };

    box.innerHTML = '';
    const item = document.createElement('div');
    item.className = 'release-item release-item-static selected';
    const infoEl = buildFirmwareInfo(fw);

    if (image) {
        const usageEl = document.createElement('div');
        usageEl.className = 'firmware-usage';
        const imgLen = image.data.length;
        const capText = flashSize > 0
            ? `${formatBytes(imgLen)} / ${formatBytes(flashSize)} (${((imgLen / flashSize) * 100).toFixed(1)}%)`
            : `${formatBytes(imgLen)}`;
        usageEl.textContent = `镜像体积: ${capText} · 格式: ${(image.format || 'bin').toUpperCase()} · 基地址: 0x${(image.baseAddress || 0).toString(16)}`;
        infoEl.appendChild(usageEl);

        const check = validateFirmwareImage(image);
        if (!check.ok) {
            item.classList.add('is-invalid');
            const warnEl = document.createElement('div');
            warnEl.className = 'firmware-alert-error';
            warnEl.textContent = check.reason;
            infoEl.appendChild(warnEl);
        }
    } else if (parseErr) {
        item.classList.add('is-invalid');
        const warnEl = document.createElement('div');
        warnEl.className = 'firmware-alert-error';
        warnEl.textContent = parseErr;
        infoEl.appendChild(warnEl);
    }

    item.appendChild(infoEl);
    box.appendChild(item);
}

/**
 * 在线烧录：读取站点 firmware/ 目录
 */
function renderOnlineTab(contentEl) {
    contentEl.innerHTML = `
        <div class="section-card">
            <h3>在线烧录</h3>
            <div class="online-repo">
                <span>固件来源：<b>${FIRMWARE_DIR}/</b></span>
                <button class="btn-ghost" id="btn-gh-refresh" title="重新读取固件列表">${REFRESH_SVG}<span>刷新固件</span></button>
            </div>
            <div class="release-list" id="gh-release-list">
                <div class="release-hint">正在读取固件列表…</div>
            </div>
            <div class="flash-options">
                <label class="flash-option"><input type="checkbox" id="opt-erase" checked><span>擦除</span></label>
                <label class="flash-option"><input type="checkbox" id="opt-verify" checked><span>校验</span></label>
                <label class="flash-option"><input type="checkbox" id="opt-reset" checked><span>重置</span></label>
                <label class="flash-option"><input type="checkbox" id="opt-unprotect"><span>解除保护</span></label>
            </div>
            <div class="status-line" id="flash-status">状态: 就绪</div>
            <div class="progress-track"><div class="progress-bar" id="flash-progress"></div></div>
        </div>
        ${buildDeviceOpsHtml()}
        ${buildLogSectionHtml()}
    `;

    bindDeviceOps();
    bindLogToolbar();
    renderLog();

    const refreshBtn = document.getElementById('btn-gh-refresh');
    if (refreshBtn) {
        refreshBtn.addEventListener('click', async () => {
            refreshBtn.disabled = true;
            refreshBtn.classList.add('is-loading');
            try {
                await loadFirmwareList(true);
            } finally {
                refreshBtn.classList.remove('is-loading');
                refreshBtn.disabled = false;
            }
        });
    }

    loadFirmwareList(false);
}

/**
 * 读取并渲染固件列表
 * @param {boolean} force - 是否跳过缓存
 */
async function loadFirmwareList(force) {
    const listEl = document.getElementById('gh-release-list');
    if (!listEl) return;

    if (force) {
        firmwareCache = null;
        listEl.innerHTML = '<div class="release-hint">正在读取固件列表…</div>';
    }

    try {
        const list = await fetchFirmwares(force);
        renderFirmwareList(listEl, list);
    } catch (err) {
        listEl.innerHTML = `<div class="release-hint release-hint-error">固件列表加载失败：${escapeHtml(err.message || String(err))}，可稍后点「刷新固件」重试。</div>`;
        console.warn('[在线烧录] 读取固件列表出错', err);
    }
}

/**
 * 从文件名推断版本号（与 tools/sync_firmware.py 规则一致）
 */
function parseTagFromFileName(name) {
    const m = /[vV](\d+(?:\.\d+){1,3})/.exec(name);
    if (m) return `v${m[1]}`;
    return name.replace(/\.[^.]+$/, '');
}

function formatFileDate(ms) {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 格式角标（BIN / HEX / ELF）
 */
function createFormatBadge(fileName) {
    const ext = (fileName.split('.').pop() || '').toUpperCase();
    if (!['BIN', 'HEX', 'ELF'].includes(ext)) return null;
    const badge = document.createElement('span');
    badge.className = 'release-badge release-badge-fmt';
    badge.textContent = ext;
    return badge;
}

/**
 * 构建固件信息块（在线列表与本地文件共用）
 * @param {{tag:string, name?:string, publishedAt?:string, fileName:string, size:number, prerelease?:boolean}} fw
 * @param {{isLatest?:boolean}} opts
 */
function buildFirmwareInfo(fw, opts = {}) {
    const info = document.createElement('div');
    info.className = 'release-info';

    const title = document.createElement('div');
    title.className = 'release-title';
    title.textContent = fw.tag;

    const fmt = createFormatBadge(fw.fileName);
    if (fmt) title.appendChild(fmt);

    if (opts.isLatest) {
        const badge = document.createElement('span');
        badge.className = 'release-badge';
        badge.textContent = '最新';
        title.appendChild(badge);
    }
    if (fw.prerelease) {
        const badge = document.createElement('span');
        badge.className = 'release-badge release-badge-pre';
        badge.textContent = '预发布';
        title.appendChild(badge);
    }

    const meta = document.createElement('div');
    meta.className = 'release-meta';
    const parts = [];
    if (fw.name && fw.name !== fw.tag) parts.push(fw.name);
    if (fw.publishedAt) parts.push(fw.publishedAt);
    if (fw.fileName) parts.push(fw.fileName);
    if (fw.size) parts.push(formatBytes(fw.size));
    meta.textContent = parts.join(' · ');

    info.appendChild(title);
    info.appendChild(meta);
    return info;
}

function renderFirmwareList(listEl, list) {
    if (!list.length) {
        listEl.innerHTML = '<div class="release-hint">暂无可用固件，请稍后点「刷新固件」重试。</div>';
        console.warn(`[在线烧录] ${MANIFEST_URL} 里没有可用条目`);
        return;
    }

    listEl.innerHTML = '';

    list.forEach((fw, index) => {
        const item = document.createElement('label');
        item.className = 'release-item';

        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'fw-release';
        radio.value = fw.fileName;
        radio.checked = fw.fileName === selectedFirmwareFile
            || (!selectedFirmwareFile && index === 0);
        if (radio.checked) selectedFirmwareFile = fw.fileName;
        radio.addEventListener('change', () => {
            selectedFirmwareFile = fw.fileName;
            renderFirmwareSelection();
        });

        item.appendChild(radio);
        item.appendChild(buildFirmwareInfo(fw, { isLatest: index === 0 }));
        listEl.appendChild(item);
    });

    renderFirmwareSelection();
}

function renderFirmwareSelection() {
    document.querySelectorAll('#gh-release-list .release-item').forEach((el) => {
        const radio = el.querySelector('input[type="radio"]');
        el.classList.toggle('selected', !!(radio && radio.checked));
    });
}

/**
 * 取固件列表（只读站点 firmware/manifest.json）
 * @returns {Promise<Array>}
 */
async function fetchFirmwares(force) {
    if (firmwareCache && !force) return firmwareCache;
    firmwareCache = await fetchLocalManifest();
    return firmwareCache;
}

/**
 * 读站点 firmware/manifest.json
 */
async function fetchLocalManifest() {
    const res = await fetch(MANIFEST_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`清单 HTTP ${res.status}`);

    const data = await res.json();
    const list = Array.isArray(data.firmwares) ? data.firmwares : [];

    return list
        .filter((f) => f && f.tag && f.file)
        .map((f) => ({
            tag: String(f.tag),
            name: f.name || String(f.tag),
            publishedAt: f.date || '',
            fileName: String(f.file),
            size: Number(f.size) || 0,
            sha256: String(f.sha256 || '').toLowerCase(),
            prerelease: !!f.prerelease,
        }));
}

/**
 * 读取选中固件（站点同源），返回 Uint8Array
 *
 * 完整性靠清单里的 sha256：
 * - `.bin` 是裸数据，没有任何内部校验，必须靠它兜底；
 * - `.hex` 自带逐行校验和，清单里不填 sha256 就跳过这一步
 *   （.hex 是文本，git 的 CRLF/LF 规范化会改变字节数，登记了反而容易误报）。
 */
async function downloadFirmware(fw) {
    const url = `./${FIRMWARE_DIR}/${encodeURIComponent(fw.fileName)}?v=${encodeURIComponent(fw.tag)}`;
    appendLog(`正在读取固件 ${fw.tag}…`);

    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
        console.warn(`[在线烧录] 固件读取失败 ${url}`, res.status);
        throw new Error(`固件读取失败（HTTP ${res.status}）`);
    }

    const bytes = await readBodyWithProgress(res, fw.size);

    if (!fw.sha256) {
        appendLog('清单未登记 SHA-256，跳过完整性校验');
        return bytes;
    }

    appendLog(`校验 SHA-256…（期望 ${fw.sha256}）`);
    const started = performance.now();
    const actual = await sha256Hex(bytes);
    const cost = Math.max(1, Math.round(performance.now() - started));

    if (actual !== fw.sha256) {
        appendLog(`SHA-256 不匹配：期望 ${fw.sha256}，实际 ${actual}`, true);
        console.warn(`[在线烧录] SHA-256 不匹配 expect=${fw.sha256} actual=${actual}`);
        throw new Error('固件完整性校验失败（SHA-256 不匹配），请刷新固件清单后重试');
    }
    appendLog(`SHA-256 校验通过（实际 ${actual}，${formatBytes(bytes.length)}，${cost} ms）`);
    return bytes;
}

/**
 * 计算字节流的 SHA-256（小写十六进制）
 */
async function sha256Hex(bytes) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 流式读取响应体，同时更新下载进度
 */
async function readBodyWithProgress(res, expectedSize) {
    const total = Number(res.headers.get('content-length')) || expectedSize || 0;

    if (!res.body) {
        return new Uint8Array(await res.arrayBuffer());
    }

    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;

    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;

        const bar = document.getElementById('flash-progress');
        const statusEl = document.getElementById('flash-status');
        if (bar && total > 0) bar.style.width = `${((received / total) * 100).toFixed(1)}%`;
        if (statusEl) {
            statusEl.textContent = `状态: 下载中 ${formatBytes(received)}` + (total ? ` / ${formatBytes(total)}` : '');
        }
    }

    const out = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
    }
    return out;
}

/**
 * 在线烧录：读取站点固件并烧录
 */
async function handleOnlineFlash() {
    const statusEl = document.getElementById('flash-status');
    const flashBtn = document.getElementById('btn-flash');

    if (!firmwareCache || !firmwareCache.length) {
        await showMessage('提示', '暂无可用固件，请稍后点「刷新固件」重试');
        return;
    }

    if (!selectedFirmwareFile) {
        await showMessage('提示', '请先选择一个固件版本');
        return;
    }
    const fw = firmwareCache.find((f) => f.fileName === selectedFirmwareFile);
    if (!fw) {
        await showMessage('提示', '版本信息已失效，请点「刷新固件」重试');
        return;
    }

    let finishedOk = false;
    setBusy(true);
    try {
        if (flashBtn) flashBtn.textContent = '烧录中...';
        if (statusEl) statusEl.textContent = `状态: 读取 ${fw.tag} 固件`;

        const bytes = await downloadFirmware(fw);
        appendLog(`固件就绪: ${fw.fileName}（${formatBytes(bytes.length)}）`);

        // 必须带文件名解析：否则 .hex 会被当成裸二进制写入
        const image = parseFirmware(bytes, fw.fileName);
        appendLog(`解析格式: ${image.format}，基地址 0x${(image.baseAddress || 0).toString(16)}，镜像体积 ${formatBytes(image.data.length)}`);

        const check = validateFirmwareImage(image);
        if (!check.ok) {
            appendLog(`烧录拦截: ${check.reason}`, true);
            if (statusEl) statusEl.textContent = '状态: 固件校验拦截';
            await showMessage('固件体积/地址拦截', check.reason);
            return;
        }

        if (statusEl) statusEl.textContent = '状态: 烧录中';
        lastPhase = '';
        lastMilestone = -1;
        await flasher.flash(image, readFlashOptions());

        if (statusEl) statusEl.textContent = '状态: 烧录完成';
        appendLog('烧录完成');
        await showMessage('烧录完成', `${fw.tag} 固件烧录成功，设备已重置。`);
        finishedOk = true;
    } catch (err) {
        if (statusEl) statusEl.textContent = '状态: 烧录失败';
        appendLog(`烧录失败: ${err.message || err}`, true);
        await showMessage('烧录失败', err.message || String(err));
    } finally {
        setBusy(false);
        if (flashBtn) flashBtn.textContent = '烧录';
    }

    if (finishedOk) {
        await handleDisconnect();
    }
}

/**
 * 读取烧录选项
 */
function readFlashOptions() {
    return {
        erase: getOptionChecked('opt-erase', true),
        verify: getOptionChecked('opt-verify', true),
        reset: getOptionChecked('opt-reset', true),
        unprotect: getOptionChecked('opt-unprotect', false),
    };
}

function formatBytes(n) {
    if (!n) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function formatBytesHex(bytes) {
    if (!bytes || !bytes.length) return '';
    return Array.from(bytes, (b) => (b & 0xff).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function formatBootloaderVersion(bytes) {
    if (!bytes || !bytes.length) return '未知';
    const hexStr = formatBytesHex(bytes);
    // WCH BootROM 版本号常见格式：[0x00, major, minor, 0x00] 或 [major, minor, ...]
    if (bytes.length >= 3 && bytes[0] === 0 && bytes[1] > 0) {
        return `v${bytes[1]}.${bytes[2]} (${hexStr})`;
    }
    if (bytes.length >= 2 && bytes[0] > 0) {
        return `v${bytes[0]}.${bytes[1]} (${hexStr})`;
    }
    return `0x${hexStr}`;
}

function formatHex32(value) {
    return `0x${((value >>> 0).toString(16)).toUpperCase().padStart(8, '0')}`;
}

function formatRegisterFields(fields) {
    if (!Array.isArray(fields) || !fields.length) return [];
    return fields.map((f) => {
        const valStr = f.value > 9 ? `0x${f.value.toString(16).toUpperCase()}` : String(f.value);
        return `${f.name}=${valStr}${f.explanation ? ` (${f.explanation})` : ''}`;
    });
}

function logChipDiagnostics(info, title = '芯片诊断信息') {
    if (!info) return;
    const flashSizeText = info.chip?.flashSize ? formatBytes(info.chip.flashSize) : '未知';
    const btverText = formatBootloaderVersion(info.bootloader);
    const uidHex = formatBytesHex(info.uid) || '未知';
    const isProtected = Boolean(info.codeFlashProtected);

    appendLog(`--- ${title} ---`);
    appendLog(`芯片型号: ${info.name || '未知'}`);
    appendLog(`Flash 容量: ${flashSizeText}`);
    appendLog(`Bootloader: ${btverText}`);
    appendLog(`读保护: ${isProtected ? '已保护' : '未保护'}`);
    appendLog(`UID: ${uidHex}`);

    const regs = Array.isArray(info.config) ? info.config : [];
    for (const reg of regs) {
        const expSuffix = reg.explanation ? ` (${reg.explanation})` : '';
        appendLog(`选项字节 ${reg.name}: ${formatHex32(reg.value)}${expSuffix}`);
        const fieldItems = formatRegisterFields(reg.fields);
        if (fieldItems.length > 0) {
            appendLog(`位字段 ${reg.name}: ${fieldItems.join(' · ')}`);
        }
    }

    const ua = typeof navigator !== 'undefined' && navigator?.userAgent ? ` / ${navigator.userAgent}` : '';
    appendLog(`环境: 配置器 ${APP_VERSION}${ua}`);
    appendLog('--------------------');
}

function buildChipDetailStrip() {
    const strip = document.createElement('div');
    strip.className = 'chip-detail-strip';
    strip.id = 'chip-detail-strip';

    const flashSizeText = chipInfo?.chip?.flashSize ? formatBytes(chipInfo.chip.flashSize) : '未知';
    const btverText = formatBootloaderVersion(chipInfo?.bootloader);
    const uidHex = formatBytesHex(chipInfo?.uid) || '未知';
    const isProtected = Boolean(chipInfo?.codeFlashProtected);

    // 第一行：芯片基础硬件信息
    const baseRow = document.createElement('div');
    baseRow.className = 'chip-detail-row';

    const items = [
        { label: '芯片型号', value: chipInfo?.name || '未知' },
        { label: 'Flash 容量', value: flashSizeText },
        { label: 'Bootloader', value: btverText },
    ];

    for (const item of items) {
        const cell = document.createElement('div');
        cell.className = 'chip-detail-item';
        const lbl = document.createElement('span');
        lbl.className = 'chip-detail-label';
        lbl.textContent = item.label;
        const val = document.createElement('span');
        val.className = 'chip-detail-val';
        val.textContent = item.value;
        cell.appendChild(lbl);
        cell.appendChild(val);
        baseRow.appendChild(cell);
    }

    // 读保护徽章
    const protCell = document.createElement('div');
    protCell.className = 'chip-detail-item';
    const protLbl = document.createElement('span');
    protLbl.className = 'chip-detail-label';
    protLbl.textContent = '读保护';
    const protBadge = document.createElement('span');
    protBadge.className = `chip-protect-badge ${isProtected ? 'is-protected' : 'is-unprotected'}`;
    protBadge.textContent = isProtected ? '已保护' : '未保护';
    protCell.appendChild(protLbl);
    protCell.appendChild(protBadge);
    baseRow.appendChild(protCell);

    // UID + 一键复制
    const uidCell = document.createElement('div');
    uidCell.className = 'chip-detail-item chip-detail-uid';
    const uidLbl = document.createElement('span');
    uidLbl.className = 'chip-detail-label';
    uidLbl.textContent = 'UID';
    const uidVal = document.createElement('code');
    uidVal.className = 'chip-uid-mono';
    uidVal.textContent = uidHex;
    uidCell.appendChild(uidLbl);
    uidCell.appendChild(uidVal);

    if (chipInfo?.uid && chipInfo.uid.length > 0) {
        const copyUidBtn = document.createElement('button');
        copyUidBtn.type = 'button';
        copyUidBtn.className = 'btn-copy-inline';
        copyUidBtn.id = 'btn-copy-uid';
        copyUidBtn.textContent = '复制';
        copyUidBtn.addEventListener('click', async () => {
            try {
                await copyTextToClipboard(uidHex);
                copyUidBtn.textContent = '已复制';
                setTimeout(() => {
                    const btn = document.getElementById('btn-copy-uid');
                    if (btn) btn.textContent = '复制';
                }, 1500);
            } catch (err) {
                await showMessage('复制失败', err && err.message ? err.message : String(err));
            }
        });
        uidCell.appendChild(copyUidBtn);
    }
    baseRow.appendChild(uidCell);
    strip.appendChild(baseRow);

    // 第二行：选项字节（Option Bytes）解析标签与可折叠位字段明细
    const regs = Array.isArray(chipInfo?.config) ? chipInfo.config : [];
    if (regs.length > 0) {
        const cfgRow = document.createElement('div');
        cfgRow.className = 'chip-config-row';

        const cfgTitle = document.createElement('span');
        cfgTitle.className = 'chip-detail-label';
        cfgTitle.textContent = '选项字节';
        cfgRow.appendChild(cfgTitle);

        const pillsWrap = document.createElement('div');
        pillsWrap.className = 'chip-reg-pills';

        const fieldEntries = [];
        for (const reg of regs) {
            const pill = document.createElement('span');
            pill.className = 'chip-reg-pill';

            const nameSpan = document.createElement('span');
            nameSpan.className = 'chip-reg-name';
            nameSpan.textContent = reg.name;

            const hexSpan = document.createElement('code');
            hexSpan.className = 'chip-reg-hex';
            hexSpan.textContent = formatHex32(reg.value);

            pill.appendChild(nameSpan);
            pill.appendChild(hexSpan);

            if (reg.explanation) {
                const expSpan = document.createElement('span');
                expSpan.className = 'chip-reg-exp';
                expSpan.textContent = reg.explanation;
                pill.appendChild(expSpan);
            }

            const fieldSummary = formatRegisterFields(reg.fields);
            if (fieldSummary.length > 0) {
                pill.title = fieldSummary.join(' · ');
                fieldEntries.push({ regName: reg.name, items: fieldSummary });
            }

            pillsWrap.appendChild(pill);
        }

        cfgRow.appendChild(pillsWrap);

        if (fieldEntries.length > 0) {
            const details = document.createElement('details');
            details.className = 'chip-fields-details';

            const summary = document.createElement('summary');
            summary.textContent = '位字段';
            details.appendChild(summary);

            const body = document.createElement('div');
            body.className = 'chip-fields-body';
            for (const entry of fieldEntries) {
                const line = document.createElement('div');
                line.className = 'chip-fields-line';
                const regTag = document.createElement('span');
                regTag.className = 'chip-reg-name';
                regTag.textContent = `${entry.regName}:`;
                const text = document.createElement('span');
                text.className = 'chip-fields-text';
                text.textContent = entry.items.join(' · ');
                line.appendChild(regTag);
                line.appendChild(text);
                body.appendChild(line);
            }
            details.appendChild(body);
            cfgRow.appendChild(details);
        }

        strip.appendChild(cfgRow);
    }

    return strip;
}

function buildStatusBar() {
    const bar = document.createElement('div');
    bar.className = 'status-bar';

    const info = document.createElement('div');
    info.className = 'status-info';

    const dot = document.createElement('div');
    dot.className = `status-dot ${connected ? 'connected' : 'disconnected'}`;

    const text = document.createElement('span');
    if (connected && chipInfo) {
        text.textContent = `芯片型号: ${chipInfo.name}`;
    } else {
        text.textContent = '未连接';
    }

    info.appendChild(dot);
    info.appendChild(text);

    const right = document.createElement('div');
    right.style.cssText = 'display:flex;align-items:center;gap:12px;';

    const version = document.createElement('span');
    version.className = 'status-chip';
    version.textContent = `配置器 ${APP_VERSION}`;
    right.appendChild(version);

    if (connected) {
        const verifyBtn = document.createElement('button');
        verifyBtn.className = 'btn';
        verifyBtn.id = 'btn-verify';
        verifyBtn.textContent = '仅校验';
        verifyBtn.disabled = isBusy;
        verifyBtn.addEventListener('click', handleVerify);
        right.appendChild(verifyBtn);

        const flashBtn = document.createElement('button');
        flashBtn.className = 'btn-primary';
        flashBtn.id = 'btn-flash';
        flashBtn.textContent = '烧录';
        flashBtn.disabled = isBusy;
        flashBtn.addEventListener('click', handleFlash);
        right.appendChild(flashBtn);
    }

    bar.appendChild(info);
    bar.appendChild(right);
    return bar;
}

//--------------------------------------------------------------------+
// 外部：断开连接（供 app.js 在切换页面时调用）
//--------------------------------------------------------------------+
export async function disconnectFlash() {
    if (connected) {
        connected = false;
        if (flasher) {
            try { await flasher.close(); } catch (e) {}
        }
        flasher = null;
        chipInfo = null;
    }
}

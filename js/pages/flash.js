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
import { t } from '../i18n/index.js';

const FLASHER_VERSION = 'v0.2.0';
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
let showAllFirmwares = false;      // 是否展开全部历史可烧录固件（默认折叠仅显示最新）
let selectedLocalFile = null;      // 当前选中的本地固件 File（跨 Tab 保持）
let selectedLocalMeta = null;      // 解析后的本地固件元数据 { image, error }
const flashOptionsState = {
    erase: true,
    verify: true,
    reset: true,
    unprotect: false,
};

// 日志（跨渲染保留；历史条目保持写入时的语言）
const logLines = [];

export function isFlashBusy() {
    return isBusy;
}

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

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
    if (!ok) throw new Error(t('flash.errClipboard'));
}

function buildLogSectionHtml() {
    return `
        <div class="log-panel">
            <div class="log-toolbar">
                <span class="log-toolbar-title">${escapeHtml(t('flash.logTitle'))} <span class="log-count" id="flash-log-count">${escapeHtml(t('flash.logCount', { count: logLines.length }))}</span></span>
                <div class="log-toolbar-actions">
                    <button type="button" class="btn-ghost btn-log-tool" id="btn-log-copy">${escapeHtml(t('flash.btnCopyLog'))}</button>
                    <button type="button" class="btn-ghost btn-log-tool" id="btn-log-clear">${escapeHtml(t('flash.btnClearLog'))}</button>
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
                copyBtn.textContent = t('common.copied');
                setTimeout(() => {
                    const btn = document.getElementById('btn-log-copy');
                    if (btn) btn.textContent = t('flash.btnCopyLog');
                }, 1500);
            } catch (err) {
                await showMessage(t('common.copyFailed'), err && err.message ? err.message : String(err));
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

    if (countEl) countEl.textContent = t('flash.logCount', { count: logLines.length });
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

    const progressBar = document.getElementById('flash-progress');
    if (progressBar) progressBar.style.width = `${pctStr}%`;

    const statusEl = document.getElementById('flash-status');
    if (statusEl) {
        statusEl.textContent = t('flash.statusPhase', {
            phase: event.phase,
            done,
            total,
            percent: pctStr,
        });
    }

    if (event.phase !== lastPhase) {
        lastPhase = event.phase;
        lastMilestone = -1;
    }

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
    if (typeof navigator === 'undefined' || !navigator.usb || typeof navigator.usb.getDevices !== 'function') {
        hasPairedUsbDevice = false;
        return false;
    }

    let found = false;
    try {
        const devices = await navigator.usb.getDevices();
        found = devices.some(
            (d) => WCH_ISP_VENDOR_IDS.includes(d.vendorId) && d.productId === WCH_ISP_PRODUCT_ID
        );
    } catch {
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
        if (btn) { btn.disabled = true; btn.textContent = t('flash.btnConnecting'); }
        if (reconnectBtn) reconnectBtn.disabled = true;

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
            return;
        }
        if (flasher) {
            try { await flasher.close(); } catch (e) {}
        }
        flasher = null;
        connected = false;
        chipInfo = null;
        await showMessage(t('flash.connectFailed'), err && err.message ? err.message : String(err));
    } finally {
        rerenderIfActive();
    }
}

async function handleReconnect() {
    const reconnectBtn = document.getElementById('flash-btn-reconnect');
    const connectBtn = document.getElementById('flash-btn-connect');
    try {
        if (reconnectBtn) { reconnectBtn.disabled = true; reconnectBtn.textContent = t('flash.btnReconnecting'); }
        if (connectBtn) connectBtn.disabled = true;

        const { WchIspFlasher } = await import('../flasher.js');
        const { WebUsbTransport } = await import('../webusb.js');

        const transports = await WebUsbTransport.openPaired();
        if (!transports.length) {
            throw new Error(t('flash.noPairedUsb'));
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
        await showMessage(t('flash.reconnectFailed'), err && err.message ? err.message : String(err));
        await probePairedUsbDevice();
    } finally {
        rerenderIfActive();
    }
}

//--------------------------------------------------------------------+
// 全局操作互斥锁（防止并发 WebUSB 传输冲突 + 忙碌态切语保护）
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
    const langBtn = document.getElementById('lang-switch-btn');
    if (langBtn) {
        langBtn.disabled = isBusy;
        langBtn.setAttribute('title', isBusy ? t('lang.busyLockedTitle') : t('lang.toggleTitle'));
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
        flasher = null;
    }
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
        return { ok: false, reason: t('flash.emptyImageReason') };
    }
    const baseAddress = image.baseAddress || 0;
    if (baseAddress !== 0) {
        return {
            ok: false,
            reason: t('flash.baseAddressReason', { baseAddress: baseAddress.toString(16) }),
        };
    }
    const flashSize = chipInfo?.chip?.flashSize || 0;
    if (flashSize > 0 && image.data.length > flashSize) {
        return {
            ok: false,
            reason: t('flash.sizeExceedReason', {
                imageSize: formatBytes(image.data.length),
                flashSize: formatBytes(flashSize),
            }),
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
            error: t('flash.invalidExt', { name: file.name }),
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
            error: t('flash.parseFailed', { message: err && err.message ? err.message : String(err) }),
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
        await showMessage(t('flash.promptTitle'), t('flash.connectFirst'));
        return;
    }

    if (currentFlashTab === 'online') {
        await handleOnlineFlash();
        return;
    }

    if (!selectedLocalFile) {
        await showMessage(t('flash.promptTitle'), t('flash.selectFileFirst'));
        return;
    }

    if (selectedLocalMeta?.error || !selectedLocalMeta?.image) {
        await showMessage(t('flash.cannotFlashTitle'), selectedLocalMeta?.error || t('flash.firmwareNotParsed'));
        return;
    }

    const check = validateFirmwareImage(selectedLocalMeta.image);
    if (!check.ok) {
        appendLog(t('flash.logFlashBlocked', { reason: check.reason }), true);
        await showMessage(t('flash.interceptTitle'), check.reason);
        return;
    }

    const options = readFlashOptions();

    const flashBtn = document.getElementById('btn-flash');
    const statusEl = document.getElementById('flash-status');

    let finishedOk = false;
    setBusy(true);
    try {
        if (flashBtn) flashBtn.textContent = t('flash.btnFlashing');
        if (statusEl) statusEl.textContent = t('flash.statusFlashing');

        lastPhase = '';
        lastMilestone = -1;
        await flasher.flash(selectedLocalMeta.image, options);

        if (statusEl) statusEl.textContent = t('flash.statusFlashDone');
        appendLog(t('flash.logFlashDone'));
        await showMessage(t('flash.flashSuccessTitle'), t('flash.flashLocalSuccessMsg'));
        finishedOk = true;
    } catch (err) {
        if (statusEl) statusEl.textContent = t('flash.statusFlashFailed');
        appendLog(t('flash.logFlashFailed', { message: err.message }), true);
        await showMessage(t('flash.flashFailedTitle'), err.message || String(err));
    } finally {
        setBusy(false);
        if (flashBtn) flashBtn.textContent = t('flash.btnFlash');
    }

    if (finishedOk) {
        await handleDisconnect();
    }
}

//--------------------------------------------------------------------+
// 仅校验（独立只读校验入口，不擦除、不写入、不重置）
//--------------------------------------------------------------------+
async function handleVerify() {
    if (isBusy) return;
    if (!connected || !flasher) {
        await showMessage(t('flash.promptTitle'), t('flash.connectFirst'));
        return;
    }

    const verifyBtn = document.getElementById('btn-verify');
    const statusEl = document.getElementById('flash-status');

    if (currentFlashTab === 'local') {
        if (!selectedLocalFile) {
            await showMessage(t('flash.promptTitle'), t('flash.selectFileFirst'));
            return;
        }
        if (selectedLocalMeta?.error || !selectedLocalMeta?.image) {
            await showMessage(t('flash.cannotVerifyTitle'), selectedLocalMeta?.error || t('flash.firmwareNotParsed'));
            return;
        }

        const check = validateFirmwareImage(selectedLocalMeta.image);
        if (!check.ok) {
            appendLog(t('flash.logVerifyBlocked', { reason: check.reason }), true);
            await showMessage(t('flash.interceptTitle'), check.reason);
            return;
        }

        setBusy(true);
        try {
            if (verifyBtn) verifyBtn.textContent = t('flash.btnVerifying');
            if (statusEl) statusEl.textContent = t('flash.statusVerifying');

            lastPhase = '';
            lastMilestone = -1;
            await flasher.verifyFirmware(selectedLocalMeta.image);

            if (statusEl) statusEl.textContent = t('flash.statusVerifyMatch');
            appendLog(t('flash.logVerifyMatch'));
            await showMessage(t('flash.verifyMatchTitle'), t('flash.verifyLocalMatchMsg'));
        } catch (err) {
            if (statusEl) statusEl.textContent = t('flash.statusVerifyFailed');
            appendLog(t('flash.logVerifyFailed', { message: err.message || err }), true);
            await showMessage(t('flash.verifyFailedTitle'), err && err.message ? err.message : String(err));
        } finally {
            setBusy(false);
            if (verifyBtn) verifyBtn.textContent = t('flash.btnVerify');
        }
        return;
    }

    if (!firmwareCache || !firmwareCache.length) {
        await showMessage(t('flash.promptTitle'), t('flash.noFirmwareAvailable'));
        return;
    }

    if (!selectedFirmwareFile) {
        await showMessage(t('flash.promptTitle'), t('flash.selectVersionFirst'));
        return;
    }
    const fw = firmwareCache.find((f) => f.fileName === selectedFirmwareFile);
    if (!fw) {
        await showMessage(t('flash.promptTitle'), t('flash.versionExpired'));
        return;
    }

    setBusy(true);
    try {
        if (verifyBtn) verifyBtn.textContent = t('flash.btnVerifying');
        if (statusEl) statusEl.textContent = t('flash.statusReadingFw', { tag: fw.tag });

        const bytes = await downloadFirmware(fw);
        appendLog(t('flash.logFwReady', { fileName: fw.fileName, size: formatBytes(bytes.length) }));

        const image = parseFirmware(bytes, fw.fileName);
        appendLog(t('flash.logImageParsed', {
            format: image.format,
            baseAddress: (image.baseAddress || 0).toString(16),
            size: formatBytes(image.data.length),
        }));

        const check = validateFirmwareImage(image);
        if (!check.ok) {
            appendLog(t('flash.logVerifyBlocked', { reason: check.reason }), true);
            if (statusEl) statusEl.textContent = t('flash.statusVerifyBlocked');
            await showMessage(t('flash.interceptTitle'), check.reason);
            return;
        }

        if (statusEl) statusEl.textContent = t('flash.statusVerifying');
        lastPhase = '';
        lastMilestone = -1;
        await flasher.verifyFirmware(image);

        if (statusEl) statusEl.textContent = t('flash.statusVerifyMatch');
        appendLog(t('flash.logVerifyMatchOnline', { tag: fw.tag }));
        await showMessage(t('flash.verifyMatchTitle'), t('flash.verifyOnlineMatchMsg', { tag: fw.tag }));
    } catch (err) {
        if (statusEl) statusEl.textContent = t('flash.statusVerifyFailed');
        appendLog(t('flash.logVerifyFailed', { message: err.message || err }), true);
        await showMessage(t('flash.verifyFailedTitle'), err && err.message ? err.message : String(err));
    } finally {
        setBusy(false);
        if (verifyBtn) verifyBtn.textContent = t('flash.btnVerify');
    }
}

function getOptionChecked(id, fallback) {
    const el = document.getElementById(id);
    if (!el) return fallback;
    return el.checked;
}

function buildFlashOptionsHtml() {
    return `
        <div class="flash-options">
            <label class="flash-option"><input type="checkbox" id="opt-erase"${flashOptionsState.erase ? ' checked' : ''}><span>${escapeHtml(t('flash.optErase'))}</span></label>
            <label class="flash-option"><input type="checkbox" id="opt-verify"${flashOptionsState.verify ? ' checked' : ''}><span>${escapeHtml(t('flash.optVerify'))}</span></label>
            <label class="flash-option"><input type="checkbox" id="opt-reset"${flashOptionsState.reset ? ' checked' : ''}><span>${escapeHtml(t('flash.optReset'))}</span></label>
            <label class="flash-option"><input type="checkbox" id="opt-unprotect"${flashOptionsState.unprotect ? ' checked' : ''}><span>${escapeHtml(t('flash.optUnprotect'))}</span></label>
        </div>
    `;
}

function bindFlashOptions() {
    const map = [
        ['opt-erase', 'erase'],
        ['opt-verify', 'verify'],
        ['opt-reset', 'reset'],
        ['opt-unprotect', 'unprotect'],
    ];
    for (const [id, key] of map) {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('change', () => {
                flashOptionsState[key] = el.checked;
            });
        }
    }
}

//--------------------------------------------------------------------+
// 设备维护操作（全片擦除等，本地/在线页签均可访问）
//--------------------------------------------------------------------+
function buildDeviceOpsHtml() {
    return `
        <div class="device-ops-card">
            <div class="device-ops-head">
                <span class="device-ops-title">${escapeHtml(t('flash.opsTitle'))}</span>
                <span class="device-ops-hint">${escapeHtml(t('flash.opsHint'))}</span>
            </div>
            <div class="device-ops-actions">
                <button type="button" class="btn btn-danger-outline" id="btn-erase-all">${escapeHtml(t('flash.btnEraseAll'))}</button>
                <button type="button" class="btn btn-warning-outline" id="btn-unprotect">${escapeHtml(t('flash.btnUnprotect'))}</button>
                <button type="button" class="btn" id="btn-reset-config">${escapeHtml(t('flash.btnResetConfig'))}</button>
                <button type="button" class="btn" id="btn-reset-chip">${escapeHtml(t('flash.btnResetChip'))}</button>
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
        await showMessage(t('flash.promptTitle'), t('flash.connectFirst'));
        return;
    }

    const flashSize = chipInfo?.chip?.flashSize || 0;
    if (flashSize <= 0) {
        await showMessage(t('flash.eraseUnavailableTitle'), t('flash.eraseUnavailableMsg'));
        return;
    }

    const confirmed = await showConfirm(
        t('flash.eraseConfirmTitle'),
        t('flash.eraseConfirmMsg', { size: formatBytes(flashSize) })
    );
    if (!confirmed) return;

    const eraseBtn = document.getElementById('btn-erase-all');
    const statusEl = document.getElementById('flash-status');

    setBusy(true);
    try {
        if (eraseBtn) eraseBtn.textContent = t('flash.btnErasingAll');
        if (statusEl) statusEl.textContent = t('flash.statusErasingAll');

        lastPhase = '';
        lastMilestone = -1;
        const sectors = await flasher.eraseCode(flashSize, 'bytes');

        if (statusEl) statusEl.textContent = t('flash.statusEraseDone');
        appendLog(t('flash.logEraseDone', { sectors, size: formatBytes(flashSize) }));
        await showMessage(t('flash.eraseDoneTitle'), t('flash.eraseDoneMsg', { sectors, size: formatBytes(flashSize) }));
    } catch (err) {
        if (statusEl) statusEl.textContent = t('flash.statusEraseFailed');
        appendLog(t('flash.logEraseFailed', { message: err.message || err }), true);
        await showMessage(t('flash.eraseFailedTitle'), err && err.message ? err.message : String(err));
    } finally {
        setBusy(false);
        if (eraseBtn) eraseBtn.textContent = t('flash.btnEraseAll');
    }
}

async function handleUnprotect() {
    if (isBusy) return;
    if (!connected || !flasher) {
        await showMessage(t('flash.promptTitle'), t('flash.connectFirst'));
        return;
    }

    const confirmed = await showConfirm(
        t('flash.unprotectConfirmTitle'),
        t('flash.unprotectConfirmMsg')
    );
    if (!confirmed) return;

    const btn = document.getElementById('btn-unprotect');
    const statusEl = document.getElementById('flash-status');
    let ok = false;

    setBusy(true);
    try {
        if (btn) btn.textContent = t('flash.btnUnprotecting');
        if (statusEl) statusEl.textContent = t('flash.statusUnprotecting');

        lastPhase = '';
        lastMilestone = -1;
        await flasher.unprotect(true);

        if (statusEl) statusEl.textContent = t('flash.statusUnprotectDone');
        appendLog(t('flash.logUnprotectDone'));
        ok = true;
    } catch (err) {
        if (statusEl) statusEl.textContent = t('flash.statusUnprotectFailed');
        appendLog(t('flash.logUnprotectFailed', { message: err.message || err }), true);
        await showMessage(t('flash.unprotectFailedTitle'), err && err.message ? err.message : String(err));
    } finally {
        setBusy(false);
        if (btn) btn.textContent = t('flash.btnUnprotect');
    }

    if (ok) {
        await handleDisconnect();
        await showMessage(t('flash.unprotectDoneTitle'), t('flash.unprotectDoneMsg'));
    }
}

async function handleResetConfig() {
    if (isBusy) return;
    if (!connected || !flasher) {
        await showMessage(t('flash.promptTitle'), t('flash.connectFirst'));
        return;
    }

    const confirmed = await showConfirm(
        t('flash.resetConfigConfirmTitle'),
        t('flash.resetConfigConfirmMsg')
    );
    if (!confirmed) return;

    const btn = document.getElementById('btn-reset-config');
    const statusEl = document.getElementById('flash-status');

    setBusy(true);
    try {
        if (btn) btn.textContent = t('flash.btnResettingConfig');
        if (statusEl) statusEl.textContent = t('flash.statusResettingConfig');

        await flasher.resetConfig();
        appendLog(t('flash.logResetConfigReading'));

        chipInfo = await flasher.connect();
        logChipDiagnostics(chipInfo, t('flash.diagAfterReset'));
        appendLog(t('flash.logResetConfigRefreshed'));
        if (statusEl) statusEl.textContent = t('flash.statusResetConfigDone');
        rerenderIfActive();
        await showMessage(t('flash.resetConfigDoneTitle'), t('flash.resetConfigDoneMsg'));
    } catch (err) {
        if (statusEl) statusEl.textContent = t('flash.statusResetConfigFailed');
        appendLog(t('flash.logResetConfigFailed', { message: err.message || err }), true);
        await showMessage(t('flash.resetConfigFailedTitle'), err && err.message ? err.message : String(err));
    } finally {
        setBusy(false);
        const curBtn = document.getElementById('btn-reset-config');
        if (curBtn) curBtn.textContent = t('flash.btnResetConfig');
    }
}

async function handleResetChip() {
    if (isBusy) return;
    if (!connected || !flasher) {
        await showMessage(t('flash.promptTitle'), t('flash.connectFirst'));
        return;
    }

    const btn = document.getElementById('btn-reset-chip');
    const statusEl = document.getElementById('flash-status');
    let ok = false;

    setBusy(true);
    try {
        if (btn) btn.textContent = t('flash.btnResettingChip');
        if (statusEl) statusEl.textContent = t('flash.statusResettingChip');

        lastPhase = '';
        lastMilestone = -1;
        await flasher.reset(1);

        appendLog(t('flash.logResetChipSent'));
        ok = true;
    } catch (err) {
        if (statusEl) statusEl.textContent = t('flash.statusResetChipFailed');
        appendLog(t('flash.logResetChipFailed', { message: err.message || err }), true);
        await showMessage(t('flash.resetChipFailedTitle'), err && err.message ? err.message : String(err));
    } finally {
        setBusy(false);
        if (btn) btn.textContent = t('flash.btnResetChip');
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
        renderFlashPage(containerRef, { preserveState: true });
    }
}

export function renderFlashPage(container, { preserveState = false } = {}) {
    containerRef = container;
    container.innerHTML = '';

    const page = document.createElement('div');
    page.className = 'content-area flash-page';
    container.appendChild(page);

    const tabs = connected
        ? [
            { key: 'online', label: t('flash.tabOnline') },
            { key: 'local', label: t('flash.tabLocal') },
        ]
        : [];

    const busyAttr = isBusy ? ' disabled' : '';
    const rightHtml = connected
        ? `<div class="connect-actions">
            <button type="button" class="btn" id="btn-verify"${busyAttr}>${escapeHtml(t('flash.btnVerify'))}</button>
            <button type="button" class="btn-primary" id="btn-flash"${busyAttr}>${escapeHtml(t('flash.btnFlash'))}</button>
            <button type="button" class="btn-disconnect" id="flash-btn-disconnect"${busyAttr}>${escapeHtml(t('flash.btnDisconnect'))}</button>
        </div>`
        : `<div class="connect-actions">
            <button class="btn-connect-secondary" id="flash-btn-reconnect"${hasPairedUsbDevice ? '' : ' hidden'}>${escapeHtml(t('flash.btnReconnect'))}</button>
            <button class="btn-connect" id="flash-btn-connect">${escapeHtml(t('flash.btnConnect'))}</button>
        </div>`;

    const bar = renderTabBar(tabs, currentFlashTab, (key) => {
        currentFlashTab = key;
        setActiveTab(bar, key);
        renderContent(contentEl);
    }, rightHtml);
    page.appendChild(bar);

    const contentEl = document.createElement('div');
    contentEl.className = 'flash-content';
    page.appendChild(contentEl);

    const statusBar = buildStatusBar();
    page.appendChild(statusBar);

    const connectBtn = document.getElementById('flash-btn-connect');
    if (connectBtn) connectBtn.addEventListener('click', handleConnect);

    const reconnectBtn = document.getElementById('flash-btn-reconnect');
    if (reconnectBtn) reconnectBtn.addEventListener('click', handleReconnect);

    const disconnectBtn = document.getElementById('flash-btn-disconnect');
    if (disconnectBtn) disconnectBtn.addEventListener('click', handleDisconnect);

    const verifyBtn = document.getElementById('btn-verify');
    if (verifyBtn) verifyBtn.addEventListener('click', handleVerify);

    const flashBtn = document.getElementById('btn-flash');
    if (flashBtn) flashBtn.addEventListener('click', handleFlash);

    syncBusyControls();

    if (!connected && !preserveState) {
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
            <h3>${escapeHtml(t('flash.guideTitle'))}</h3>
            <p class="guide-intro">${escapeHtml(t('flash.guideIntro'))}</p>
            <ol class="guide-steps">
                <li>
                    <div class="step-title">${t('flash.guideStep1')}</div>
                </li>
                <li>
                    <div class="step-title">${t('flash.guideStep2')}</div>
                </li>
                <li>
                    <div class="step-title">${t('flash.guideStep3')}</div>
                </li>
                <li>
                    <div class="step-title">${t('flash.guideStep4')}</div>
                    <figure class="guide-figure">
                        <img src="images/guide/zadig-1-open.png" alt="${escapeHtml(t('flash.guideAlt1'))}" loading="lazy">
                    </figure>
                </li>
                <li>
                    <div class="step-title">${t('flash.guideStep5')}</div>
                    <figure class="guide-figure">
                        <img src="images/guide/zadig-2-list-all-devices.png" alt="${escapeHtml(t('flash.guideAlt2'))}" loading="lazy">
                    </figure>
                </li>
                <li>
                    <div class="step-title">${t('flash.guideStep6')}</div>
                    <figure class="guide-figure">
                        <img src="images/guide/zadig-3-install-driver.png" alt="${escapeHtml(t('flash.guideAlt3'))}" loading="lazy">
                    </figure>
                </li>
                <li>
                    <div class="step-title">${t('flash.guideStep7')}</div>
                    <figure class="guide-figure">
                        <img src="images/guide/zadig-4-installed.png" alt="${escapeHtml(t('flash.guideAlt4'))}" loading="lazy">
                    </figure>
                </li>
                <li>
                    <div class="step-title">${t('flash.guideStep8')}</div>
                    <figure class="guide-figure">
                        <img src="images/guide/zadig-5-webusb-connect.png" alt="${escapeHtml(t('flash.guideAlt5'))}" loading="lazy">
                    </figure>
                </li>
                <li>
                    <div class="step-title">${t('flash.guideStep9')}</div>
                </li>
            </ol>
            <div class="guide-note">
                ${t('flash.guideNote')}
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
            <h3>${escapeHtml(t('flash.localTitle'))}</h3>
            <div class="file-input-wrapper">
                <input type="file" id="firmware-file" accept=".bin,.hex,.elf">
                <label for="firmware-file" class="file-input-label">${escapeHtml(t('flash.btnSelectFile'))}</label>
            </div>
            <div class="local-file-card" id="local-file-card">
                <div class="release-hint">${escapeHtml(t('flash.noFileSelected'))}</div>
            </div>
            ${buildFlashOptionsHtml()}
            <div class="status-line" id="flash-status">${escapeHtml(t('flash.statusReady'))}</div>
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

    bindFlashOptions();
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
        box.innerHTML = `<div class="release-hint">${escapeHtml(t('flash.noFileSelected'))}</div>`;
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
        usageEl.textContent = t('flash.imageUsage', {
            cap: capText,
            format: (image.format || 'bin').toUpperCase(),
            baseAddress: (image.baseAddress || 0).toString(16),
        });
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
            <h3>${escapeHtml(t('flash.onlineTitle'))}</h3>
            <div class="online-repo">
                <span>${escapeHtml(t('flash.sourcePrefix'))}<b>${FIRMWARE_DIR}/</b></span>
                <button class="btn-ghost" id="btn-gh-refresh" title="${escapeHtml(t('flash.btnRefreshTitle'))}">${REFRESH_SVG}<span>${escapeHtml(t('flash.btnRefresh'))}</span></button>
            </div>
            <div class="release-list" id="gh-release-list">
                <div class="release-hint">${escapeHtml(t('flash.loadingList'))}</div>
            </div>
            ${buildFlashOptionsHtml()}
            <div class="status-line" id="flash-status">${escapeHtml(t('flash.statusReady'))}</div>
            <div class="progress-track"><div class="progress-bar" id="flash-progress"></div></div>
        </div>
        ${buildDeviceOpsHtml()}
        ${buildLogSectionHtml()}
    `;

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

    bindFlashOptions();
    loadFirmwareList(false);
    bindDeviceOps();
    bindLogToolbar();
    renderLog();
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
        listEl.innerHTML = `<div class="release-hint">${escapeHtml(t('flash.loadingList'))}</div>`;
    }

    try {
        const list = await fetchFirmwares(force);
        renderFirmwareList(listEl, list);
    } catch (err) {
        listEl.innerHTML = `<div class="release-hint release-hint-error">${escapeHtml(t('flash.loadListFailed', { message: err.message || String(err) }))}</div>`;
        console.warn('[online-flash] Failed to load firmware list:', err);
    }
}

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

function createFormatBadge(fileName) {
    const ext = (fileName.split('.').pop() || '').toUpperCase();
    if (!['BIN', 'HEX', 'ELF'].includes(ext)) return null;
    const badge = document.createElement('span');
    badge.className = 'release-badge release-badge-fmt';
    badge.textContent = ext;
    return badge;
}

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
        badge.textContent = t('flash.badgeLatest');
        title.appendChild(badge);
    }
    if (fw.prerelease) {
        const badge = document.createElement('span');
        badge.className = 'release-badge release-badge-pre';
        badge.textContent = t('flash.badgePrerelease');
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
        listEl.innerHTML = `<div class="release-hint">${escapeHtml(t('flash.emptyList'))}</div>`;
        console.warn(`[online-flash] No entries found in ${MANIFEST_URL}`);
        return;
    }

    listEl.innerHTML = '';

    const visibleList = showAllFirmwares ? list : list.slice(0, 1);
    if (!visibleList.some((fw) => fw.fileName === selectedFirmwareFile)) {
        selectedFirmwareFile = visibleList[0].fileName;
    }

    visibleList.forEach((fw, index) => {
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

    if (list.length > 1) {
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'btn-ghost release-toggle-btn';
        toggleBtn.id = 'btn-fw-toggle-all';
        toggleBtn.textContent = showAllFirmwares
            ? `▲ ${t('flash.collapseFirmwares')}`
            : `▼ ${t('flash.expandAllFirmwares', { total: list.length })}`;
        toggleBtn.addEventListener('click', () => {
            showAllFirmwares = !showAllFirmwares;
            renderFirmwareList(listEl, list);
        });
        listEl.appendChild(toggleBtn);
    }

    renderFirmwareSelection();
}

function renderFirmwareSelection() {
    document.querySelectorAll('#gh-release-list .release-item').forEach((el) => {
        const radio = el.querySelector('input[type="radio"]');
        el.classList.toggle('selected', !!(radio && radio.checked));
    });
}

async function fetchFirmwares(force) {
    if (firmwareCache && !force) return firmwareCache;
    firmwareCache = await fetchLocalManifest();
    return firmwareCache;
}

async function fetchLocalManifest() {
    const res = await fetch(MANIFEST_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(t('flash.errManifestHttp', { status: res.status }));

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

async function downloadFirmware(fw) {
    const url = `./${FIRMWARE_DIR}/${encodeURIComponent(fw.fileName)}?v=${encodeURIComponent(fw.tag)}`;
    appendLog(t('flash.logReadingFw', { tag: fw.tag }));

    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
        console.warn(`[online-flash] Failed to fetch firmware ${url}`, res.status);
        throw new Error(t('flash.errFirmwareHttp', { status: res.status }));
    }

    const bytes = await readBodyWithProgress(res, fw.size);

    if (!fw.sha256) {
        appendLog(t('flash.logNoSha256'));
        return bytes;
    }

    appendLog(t('flash.logVerifyingSha256', { sha256: fw.sha256 }));
    const started = performance.now();
    const actual = await sha256Hex(bytes);
    const cost = Math.max(1, Math.round(performance.now() - started));

    if (actual !== fw.sha256) {
        appendLog(t('flash.logSha256Mismatch', { expected: fw.sha256, actual }), true);
        console.warn(`[online-flash] SHA-256 mismatch expect=${fw.sha256} actual=${actual}`);
        throw new Error(t('flash.errSha256Mismatch'));
    }
    appendLog(t('flash.logSha256Pass', { actual, size: formatBytes(bytes.length), cost }));
    return bytes;
}

async function sha256Hex(bytes) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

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
            statusEl.textContent = total
                ? t('flash.statusDownloadingTotal', { received: formatBytes(received), total: formatBytes(total) })
                : t('flash.statusDownloading', { received: formatBytes(received) });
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

async function handleOnlineFlash() {
    const statusEl = document.getElementById('flash-status');
    const flashBtn = document.getElementById('btn-flash');

    if (!firmwareCache || !firmwareCache.length) {
        await showMessage(t('flash.promptTitle'), t('flash.noFirmwareAvailable'));
        return;
    }

    if (!selectedFirmwareFile) {
        await showMessage(t('flash.promptTitle'), t('flash.selectVersionFirst'));
        return;
    }
    const fw = firmwareCache.find((f) => f.fileName === selectedFirmwareFile);
    if (!fw) {
        await showMessage(t('flash.promptTitle'), t('flash.versionExpired'));
        return;
    }

    let finishedOk = false;
    setBusy(true);
    try {
        if (flashBtn) flashBtn.textContent = t('flash.btnFlashing');
        if (statusEl) statusEl.textContent = t('flash.statusReadingFw', { tag: fw.tag });

        const bytes = await downloadFirmware(fw);
        appendLog(t('flash.logFwReady', { fileName: fw.fileName, size: formatBytes(bytes.length) }));

        const image = parseFirmware(bytes, fw.fileName);
        appendLog(t('flash.logImageParsed', {
            format: image.format,
            baseAddress: (image.baseAddress || 0).toString(16),
            size: formatBytes(image.data.length),
        }));

        const check = validateFirmwareImage(image);
        if (!check.ok) {
            appendLog(t('flash.logFlashBlocked', { reason: check.reason }), true);
            if (statusEl) statusEl.textContent = t('flash.statusFlashBlocked');
            await showMessage(t('flash.interceptTitle'), check.reason);
            return;
        }

        if (statusEl) statusEl.textContent = t('flash.statusFlashing');
        lastPhase = '';
        lastMilestone = -1;
        await flasher.flash(image, readFlashOptions());

        if (statusEl) statusEl.textContent = t('flash.statusFlashDone');
        appendLog(t('flash.logFlashDone'));
        await showMessage(t('flash.flashSuccessTitle'), t('flash.flashOnlineSuccessMsg', { tag: fw.tag }));
        finishedOk = true;
    } catch (err) {
        if (statusEl) statusEl.textContent = t('flash.statusFlashFailed');
        appendLog(t('flash.logFlashFailed', { message: err.message || err }), true);
        await showMessage(t('flash.flashFailedTitle'), err.message || String(err));
    } finally {
        setBusy(false);
        if (flashBtn) flashBtn.textContent = t('flash.btnFlash');
    }

    if (finishedOk) {
        await handleDisconnect();
    }
}

function readFlashOptions() {
    flashOptionsState.erase = getOptionChecked('opt-erase', flashOptionsState.erase);
    flashOptionsState.verify = getOptionChecked('opt-verify', flashOptionsState.verify);
    flashOptionsState.reset = getOptionChecked('opt-reset', flashOptionsState.reset);
    flashOptionsState.unprotect = getOptionChecked('opt-unprotect', flashOptionsState.unprotect);
    return { ...flashOptionsState };
}

function formatBytes(n) {
    if (!n) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function formatBytesHex(bytes) {
    if (!bytes || !bytes.length) return '';
    return Array.from(bytes, (b) => (b & 0xff).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function formatBootloaderVersion(bytes) {
    if (!bytes || !bytes.length) return t('flash.unknown');
    const hexStr = formatBytesHex(bytes);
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

function logChipDiagnostics(info, title = t('flash.diagTitle')) {
    if (!info) return;
    const unknownText = t('flash.unknown');
    const flashSizeText = info.chip?.flashSize ? formatBytes(info.chip.flashSize) : unknownText;
    const btverText = formatBootloaderVersion(info.bootloader);
    const uidHex = formatBytesHex(info.uid) || unknownText;
    const isProtected = Boolean(info.codeFlashProtected);

    appendLog(`--- ${title} ---`);
    appendLog(`${t('flash.diagChipModel')}: ${info.name || unknownText}`);
    appendLog(`${t('flash.diagFlashSize')}: ${flashSizeText}`);
    appendLog(`${t('flash.diagBootloader')}: ${btverText}`);
    appendLog(`${t('flash.diagReadProtect')}: ${isProtected ? t('flash.diagProtected') : t('flash.diagUnprotected')}`);
    appendLog(`${t('flash.diagUid')}: ${uidHex}`);

    const regs = Array.isArray(info.config) ? info.config : [];
    for (const reg of regs) {
        const expSuffix = reg.explanation ? ` (${reg.explanation})` : '';
        appendLog(`${t('flash.diagOptionBytes')} ${reg.name}: ${formatHex32(reg.value)}${expSuffix}`);
        const fieldItems = formatRegisterFields(reg.fields);
        if (fieldItems.length > 0) {
            appendLog(`${t('flash.diagBitFields')} ${reg.name}: ${fieldItems.join(' · ')}`);
        }
    }

    const ua = typeof navigator !== 'undefined' && navigator?.userAgent ? ` / ${navigator.userAgent}` : '';
    appendLog(`${t('flash.diagEnv')}: ${t('flash.flasherBadge', { version: FLASHER_VERSION })}${ua}`);
    appendLog('--------------------');
}

function buildChipConfigRow(regs) {
    const cfgRow = document.createElement('div');
    cfgRow.className = 'chip-config-row';

    const cfgTitle = document.createElement('span');
    cfgTitle.className = 'chip-detail-label';
    cfgTitle.textContent = t('flash.diagOptionBytes');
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
        summary.textContent = t('flash.diagBitFields');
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

    return cfgRow;
}

function buildStatusBar() {
    const bar = document.createElement('div');

    if (!connected || !chipInfo) {
        bar.className = 'status-bar';

        const info = document.createElement('div');
        info.className = 'status-info';

        const dot = document.createElement('div');
        dot.className = 'status-dot disconnected';

        const text = document.createElement('span');
        text.textContent = t('flash.statusDisconnected');

        info.appendChild(dot);
        info.appendChild(text);

        const right = document.createElement('div');
        right.className = 'status-bar-right';

        const version = document.createElement('span');
        version.className = 'status-chip';
        version.textContent = t('flash.flasherBadge', { version: FLASHER_VERSION });
        right.appendChild(version);

        bar.appendChild(info);
        bar.appendChild(right);
        return bar;
    }

    bar.className = 'status-bar is-detailed';

    const mainRow = document.createElement('div');
    mainRow.className = 'status-bar-main';

    const dot = document.createElement('div');
    dot.className = 'status-dot connected';
    mainRow.appendChild(dot);

    const unknownText = t('flash.unknown');
    const flashSizeText = chipInfo.chip?.flashSize ? formatBytes(chipInfo.chip.flashSize) : unknownText;
    const btverText = formatBootloaderVersion(chipInfo.bootloader);
    const uidHex = formatBytesHex(chipInfo.uid) || unknownText;
    const isProtected = Boolean(chipInfo.codeFlashProtected);

    const items = [
        { label: t('flash.diagChipModel'), value: chipInfo.name || unknownText },
        { label: t('flash.diagFlashSize'), value: flashSizeText },
        { label: t('flash.diagBootloader'), value: btverText },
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
        mainRow.appendChild(cell);
    }

    const protCell = document.createElement('div');
    protCell.className = 'chip-detail-item';
    const protLbl = document.createElement('span');
    protLbl.className = 'chip-detail-label';
    protLbl.textContent = t('flash.diagReadProtect');
    const protBadge = document.createElement('span');
    protBadge.className = `chip-protect-badge ${isProtected ? 'is-protected' : 'is-unprotected'}`;
    protBadge.textContent = isProtected ? t('flash.diagProtected') : t('flash.diagUnprotected');
    protCell.appendChild(protLbl);
    protCell.appendChild(protBadge);
    mainRow.appendChild(protCell);

    const right = document.createElement('div');
    right.className = 'status-bar-right';

    const uidCell = document.createElement('div');
    uidCell.className = 'chip-detail-item';
    const uidLbl = document.createElement('span');
    uidLbl.className = 'chip-detail-label';
    uidLbl.textContent = t('flash.diagUid');
    const uidVal = document.createElement('code');
    uidVal.className = 'chip-uid-mono';
    uidVal.textContent = uidHex;
    uidCell.appendChild(uidLbl);
    uidCell.appendChild(uidVal);

    if (chipInfo.uid && chipInfo.uid.length > 0) {
        const copyUidBtn = document.createElement('button');
        copyUidBtn.type = 'button';
        copyUidBtn.className = 'btn-copy-inline';
        copyUidBtn.id = 'btn-copy-uid';
        copyUidBtn.textContent = t('common.copy');
        copyUidBtn.addEventListener('click', async () => {
            try {
                await copyTextToClipboard(uidHex);
                copyUidBtn.textContent = t('common.copied');
                setTimeout(() => {
                    const btn = document.getElementById('btn-copy-uid');
                    if (btn) btn.textContent = t('common.copy');
                }, 1500);
            } catch (err) {
                await showMessage(t('common.copyFailed'), err && err.message ? err.message : String(err));
            }
        });
        uidCell.appendChild(copyUidBtn);
    }
    right.appendChild(uidCell);

    const version = document.createElement('span');
    version.className = 'status-chip';
    version.textContent = t('flash.flasherBadge', { version: FLASHER_VERSION });
    right.appendChild(version);

    mainRow.appendChild(right);
    bar.appendChild(mainRow);

    const regs = Array.isArray(chipInfo.config) ? chipInfo.config : [];
    if (regs.length > 0) {
        bar.appendChild(buildChipConfigRow(regs));
    }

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

/**
 * flasher.js - WCH ISP 固件烧录器
 * 移植自 wchisp-web/src/flasher.ts (0.3.0)
 *
 * 烧录流程：识别芯片 → (解除保护) → 擦除 → ISP密钥 → 写入 → 校验 → 重置
 */

import { t } from './i18n/index.js';
import {
    CFG_MASK_ALL,
    CFG_MASK_RDPR_USER_DATA_WPR,
    CODE_CHUNK_SIZE,
    EEPROM_READ_CHUNK_SIZE,
    SECTOR_SIZE,
    CMD,
    commandDataErase,
    commandDataProgram,
    commandDataRead,
    commandErase,
    commandIdentify,
    commandIspEnd,
    commandIspKey,
    commandProgram,
    commandReadConfig,
    commandSetBaud,
    commandVerify,
    commandWriteConfig,
    hex,
    hexByte,
    ispKeyChecksum,
    makeXorKey,
    padToSector,
    readLe32,
    xorWithKey,
} from './protocol.js';
import { assertOk, transfer } from './transport.js';
import { ChipDatabase, chipDisplayName, explainConfig, minEraseSectorNumber } from './device.js';
import { readFirmwareFile, parseFirmware } from './format.js';

export class WchIspFlasher {
    /**
     * @param {Object} transport - WebUsbTransport 或 WebSerialTransport
     * @param {ChipDatabase} [chipDb]
     */
    constructor(transport, chipDb = new ChipDatabase()) {
        this.transport = transport;
        this.chipDb = chipDb;
        this.info = null;
        this.onProgress = null;   // 进度回调：onProgress({phase, done, total, address, message})
        this.onLog = null;        // 日志回调：onLog(message, isError)
    }

    /**
     * 连接并识别芯片
     * @param {Function} [progress]
     * @returns {Promise<object>} 芯片信息
     */
    async connect(progress) {
        this.log(t('flasher.identifying'));
        this.emitProgress({ phase: 'identify', done: 0, total: 1, message: 'Identifying chip' }, progress);
        const ident = await transfer(this.transport, commandIdentify());
        assertOk(ident, 'identify');
        if (ident.payload.length < 2) {
            throw new Error(`identify response too short: ${hex(ident.payload)}`);
        }

        const chipId = ident.payload[0];
        const deviceType = ident.payload[1];
        const chip = this.chipDb.find(chipId, deviceType);
        this.log(t('flasher.chipIdLine', {
            chipId: chipId.toString(16).padStart(2, '0'),
            deviceType: deviceType.toString(16).padStart(2, '0'),
        }));
        this.emitProgress({ phase: 'identify', done: 1, total: 1, message: chipDisplayName(chip, chipId, deviceType) }, progress);

        const config = await this.readConfig(CFG_MASK_ALL, progress);
        const codeFlashProtected = Boolean(config.length >= 3 && config[2] !== 0xa5);
        const bootloader = config.slice(14, 18);
        const uid = config.slice(18);

        this.info = {
            chipId,
            deviceType,
            chip,
            name: chipDisplayName(chip, chipId, deviceType),
            uid,
            bootloader,
            configRaw: config,
            codeFlashProtected,
            config: explainConfig(config.slice(2), chip?.configRegisters),
        };

        this.log(t('flasher.connected', { name: this.info.name }));
        this.log(`UID: ${hex(uid)}`);
        this.log(t('flasher.codeProtect', {
            state: codeFlashProtected ? t('flasher.yes') : t('flasher.no'),
        }));
        return this.info;
    }

    /**
     * 读取配置
     */
    async readConfig(mask = CFG_MASK_ALL, progress) {
        this.emitProgress({ phase: 'read-config', done: 0, total: 1 }, progress);
        const resp = await transfer(this.transport, commandReadConfig(mask));
        assertOk(resp, 'read_config');
        this.emitProgress({ phase: 'read-config', done: 1, total: 1 }, progress);
        return resp.payload;
    }

    /**
     * 写入配置
     */
    async writeConfig(mask, data) {
        const resp = await transfer(this.transport, commandWriteConfig(mask, data));
        assertOk(resp, 'write_config');
    }

    /**
     * 解除代码保护
     */
    async unprotect(force = false, progress) {
        const info = await this.ensureConnected();
        if (!force && !info.codeFlashProtected) return;
        this.log(t('flasher.unprotecting'));
        this.emitProgress({ phase: 'unprotect', done: 0, total: 1 }, progress);

        const resp = await transfer(this.transport, commandReadConfig(CFG_MASK_RDPR_USER_DATA_WPR));
        assertOk(resp, 'read_config');
        if (resp.payload.length < 14) throw new Error('read_config response too short for protection registers');

        const config = resp.payload.slice(2, 14);
        config[0] = 0xa5;
        config[1] = 0x5a;
        config.set([0xff, 0xff, 0xff, 0xff], 8);
        await this.writeConfig(CFG_MASK_RDPR_USER_DATA_WPR, config);
        this.emitProgress({ phase: 'unprotect', done: 1, total: 1 }, progress);
        await this.reset(1, progress);
    }

    /**
     * 重置芯片
     * 注意：设备收到 ISP_END 后会立即重启，USB 随之断开，导致读响应报
     * "transfer error"——这是预期行为（设备正在重启），不算失败。
     */
    async reset(reason = 1, progress) {
        this.log(t('flasher.resetting'));
        this.emitProgress({ phase: 'reset', done: 0, total: 1 }, progress);
        try {
            const resp = await transfer(this.transport, commandIspEnd(reason), 1000);
            assertOk(resp, 'isp_end');
        } catch (err) {
            // 设备已重启、USB 断开，读不到响应属正常现象
            this.log(t('flasher.resetDisconnected'));
        }
        this.emitProgress({ phase: 'reset', done: 1, total: 1 }, progress);
    }

    /**
     * 设置串口波特率
     */
    async setBaudrate(baudrate) {
        const resp = await transfer(this.transport, commandSetBaud(baudrate));
        assertOk(resp, 'set_baud');
        return resp.payload[0] !== 0xfe;
    }

    /**
     * 擦除代码 Flash
     * @returns {Promise<number>} 擦除的扇区数
     */
    async eraseCode(bytesOrSectors, unit = 'bytes', progress) {
        const info = await this.ensureConnected();
        let sectors = unit === 'sectors'
            ? bytesOrSectors
            : Math.ceil(bytesOrSectors / SECTOR_SIZE);
        sectors = Math.max(minEraseSectorNumber(info.chip, info.deviceType), sectors);

        this.log(t('flasher.erasing', { sectors }));
        this.emitProgress({ phase: 'erase', done: 0, total: sectors * SECTOR_SIZE, message: 'Erasing' }, progress);
        const resp = await transfer(this.transport, commandErase(sectors), 5000);
        assertOk(resp, 'erase');
        this.emitProgress({ phase: 'erase', done: sectors * SECTOR_SIZE, total: sectors * SECTOR_SIZE }, progress);
        return sectors;
    }

    /**
     * 完整烧录流程
     * @param {File|Uint8Array|string|Object} input - 固件文件、镜像或数据
     * @param {{erase?:boolean, verify?:boolean, reset?:boolean, unprotect?:boolean, pad?:boolean, progress?:Function, baseAddress?:number}} options
     */
    async flash(input, options = {}) {
        const info = await this.ensureConnected(options.progress);
        if (options.unprotect) await this.unprotect(false, options.progress);

        const data = await this.firmwareData(input, options);

        if (options.erase !== false) {
            await this.eraseCode(data.length, 'bytes', options.progress);
        }

        await this.beginIspKey();
        this.log(t('flasher.writing'));
        await this.writeCode(data, options.progress);
        this.log(t('flasher.writeDone', { bytes: data.length }));

        if (options.verify !== false) {
            await this.beginIspKey();
            this.log(t('flasher.verifying'));
            await this.verifyCode(data, options.progress);
        }

        if (options.reset !== false) {
            await this.reset(1, options.progress);
        }

        this.log(t('flasher.flashDone', { name: info.name }));
        return info;
    }

    /**
     * 仅校验固件
     */
    async verifyFirmware(input, options = {}) {
        const info = await this.ensureConnected(options.progress);
        const data = await this.firmwareData(input, options);
        await this.beginIspKey();
        this.log(t('flasher.verifying'));
        await this.verifyCode(data, options.progress);
        return info;
    }

    /**
     * 分块写入代码
     */
    async writeCode(data, progress) {
        const key = await this.xorKey();
        let address = 0;

        for (let off = 0; off < data.length; off += CODE_CHUNK_SIZE) {
            const chunk = data.slice(off, off + CODE_CHUNK_SIZE);
            const xored = xorWithKey(chunk, key);
            try {
                const resp = await transfer(this.transport, commandProgram(address, xored), 300);
                assertOk(resp, `program 0x${address.toString(16)}`);
                assertProgramStatus(resp, address);
            } catch (err) {
                throw new Error(t('flasher.writeFailedAt', {
                    address: address.toString(16),
                    message: err.message,
                }));
            }
            address += chunk.length;
            this.emitProgress({ phase: 'write', done: address, total: data.length, address }, progress);
        }

        const finalResp = await transfer(this.transport, commandProgram(address, new Uint8Array()), 300);
        assertOk(finalResp, `program final 0x${address.toString(16)}`);
        assertProgramStatus(finalResp, address);
    }

    /**
     * 分块校验代码
     */
    async verifyCode(data, progress) {
        const key = await this.xorKey();
        let address = 0;

        for (let off = 0; off < data.length; off += CODE_CHUNK_SIZE) {
            const chunk = data.slice(off, off + CODE_CHUNK_SIZE);
            const xored = xorWithKey(chunk, key);
            try {
                const resp = await transfer(this.transport, commandVerify(address, xored));
                assertOk(resp, 'verify response');
                if (resp.payload[0] !== 0x00) {
                    throw new Error(`Verify failed at 0x${address.toString(16)}`);
                }
            } catch (err) {
                throw new Error(t('flasher.verifyFailedAt', {
                    address: address.toString(16),
                    message: err.message,
                }));
            }
            address += chunk.length;
            this.emitProgress({ phase: 'verify', done: address, total: data.length, address }, progress);
        }
    }

    /**
     * 擦除 EEPROM / Data Flash
     */
    async eraseData(progress) {
        const info = await this.ensureConnected();
        const size = info.chip?.eepromSize ?? 0;
        if (!size) throw new Error('Chip does not advertise EEPROM/data flash support');
        const sectors = Math.max(1, Math.ceil(size / SECTOR_SIZE));
        this.emitProgress({ phase: 'eeprom-erase', done: 0, total: size }, progress);
        const resp = await transfer(this.transport, commandDataErase(sectors), 1000);
        assertOk(resp, 'data_erase');
        this.emitProgress({ phase: 'eeprom-erase', done: size, total: size }, progress);
        return sectors;
    }

    /**
     * 读取 EEPROM / Data Flash
     */
    async readData(length, progress) {
        const info = await this.ensureConnected();
        const total = length ?? info.chip?.eepromSize ?? 0;
        if (!total) throw new Error('EEPROM/data flash length is unknown; pass an explicit length');
        const out = new Uint8Array(total);
        let address = 0;
        while (address < total) {
            const n = Math.min(EEPROM_READ_CHUNK_SIZE, total - address);
            const resp = await transfer(this.transport, commandDataRead(address, n));
            assertOk(resp, 'data_read');
            const data = resp.payload.slice(2);
            if (data.length !== n) {
                throw new Error(`data_read length mismatch: expected ${n}, got ${data.length}`);
            }
            out.set(data, address);
            address += n;
            this.emitProgress({ phase: 'eeprom-read', done: address, total, address }, progress);
        }
        return out;
    }

    /**
     * 写入 EEPROM / Data Flash
     */
    async writeData(data, progress) {
        await this.ensureConnected();
        await this.beginIspKey(false);
        const key = await this.xorKey();
        let address = 0;
        for (let off = 0; off < data.length; off += CODE_CHUNK_SIZE) {
            const chunk = data.slice(off, off + CODE_CHUNK_SIZE);
            const resp = await transfer(this.transport, commandDataProgram(address, xorWithKey(chunk, key)), 5);
            assertOk(resp, `data_program 0x${address.toString(16)}`);
            address += chunk.length;
            this.emitProgress({ phase: 'eeprom-write', done: address, total: data.length, address }, progress);
        }
        const finalResp = await transfer(this.transport, commandProgram(address, new Uint8Array()), 300);
        assertOk(finalResp, `data_program final 0x${address.toString(16)}`);
        assertProgramStatus(finalResp, address);
    }

    /**
     * 重置配置寄存器为默认值
     */
    async resetConfig(registers) {
        const info = await this.ensureConnected();
        const regs = registers ?? info.chip?.configRegisters ?? [];
        await this.writeRegisterDefaults(regs, false);
    }

    /**
     * 开启芯片调试接口（如 CH58x / CH59x 的 USER_CFG）
     */
    async enableDebug() {
        const info = await this.ensureConnected();
        const regs = info.chip?.configRegisters ?? [];
        if (!regs.some(reg => reg.enableDebug !== undefined)) {
            throw new Error('Chip does not advertise an enable-debug configuration');
        }
        await this.writeRegisterDefaults(regs, true);
        const readBack = await this.readConfig(CFG_MASK_RDPR_USER_DATA_WPR);
        for (const reg of regs) {
            if (reg.enableDebug === undefined) continue;
            if (readBack.length < 2 + reg.offset + 4) {
                throw new Error(`read_config response too short to verify register ${reg.name}`);
            }
            if (readLe32(readBack, 2 + reg.offset) !== (reg.enableDebug >>> 0)) {
                throw new Error(`Failed to verify debug configuration in register ${reg.name}`);
            }
        }
    }

    async writeRegisterDefaults(registers, enableDebug) {
        const rawResp = await transfer(this.transport, commandReadConfig(CFG_MASK_RDPR_USER_DATA_WPR));
        assertOk(rawResp, 'read_config');
        if (rawResp.payload.length < 2) {
            throw new Error('read_config response too short for configuration registers');
        }
        const raw = rawResp.payload.slice(2);
        for (const reg of registers) {
            const value = enableDebug ? reg.enableDebug ?? reg.reset : reg.reset;
            if (value === undefined) continue;
            if (!Number.isInteger(reg.offset) || reg.offset < 0 || raw.length < reg.offset + 4) {
                throw new Error(`read_config response too short for register ${reg.name} at offset ${reg.offset}`);
            }
            raw[reg.offset] = value & 0xff;
            raw[reg.offset + 1] = (value >>> 8) & 0xff;
            raw[reg.offset + 2] = (value >>> 16) & 0xff;
            raw[reg.offset + 3] = (value >>> 24) & 0xff;
        }
        await this.writeConfig(CFG_MASK_RDPR_USER_DATA_WPR, raw);
    }

    /**
     * 关闭传输层
     */
    async close() {
        await this.transport.close?.();
        this.info = null;
    }

    /**
     * 开始 ISP 密钥（建立加密通道）
     */
    async beginIspKey(checkChecksum = true) {
        const info = await this.ensureConnected();
        const resp = await transfer(this.transport, commandIspKey(new Uint8Array(0x1e)));
        assertOk(resp, 'isp_key');
        if (checkChecksum) {
            const expected = ispKeyChecksum(info.uid, info.chipId);
            if (resp.payload[0] !== expected) {
                throw new Error(`isp_key checksum failed: expected 0x${expected.toString(16)}, got 0x${(resp.payload[0] ?? 0).toString(16)}`);
            }
        }
    }

    /**
     * 生成 XOR 密钥
     */
    async xorKey() {
        const info = await this.ensureConnected();
        return makeXorKey(info.uid, info.chipId);
    }

    async ensureConnected(progress) {
        return this.info ?? this.connect(progress);
    }

    async firmwareData(input, options = {}) {
        const image = await this.normalizeFirmware(input);
        if (image.data.length === 0) {
            throw new Error(t('flasher.emptyImage'));
        }
        const baseAddress = options.baseAddress ?? image.baseAddress ?? 0;
        if (baseAddress !== 0) {
            throw new Error(t('flasher.baseAddressZeroOnly', {
                baseAddress: baseAddress.toString(16),
            }));
        }
        return options.pad === false ? image.data : padToSector(image.data);
    }

    async normalizeFirmware(input) {
        if (typeof File !== 'undefined' && input instanceof File) {
            return readFirmwareFile(input);
        }
        if (typeof input === 'object' && input !== null && 'data' in input && 'segments' in input) {
            return input;
        }
        // 裸字节（Uint8Array）或字符串按二进制固件处理
        return parseFirmware(input);
    }

    /**
     * 输出日志
     */
    log(message, isError = false) {
        if (this.onLog) this.onLog(message, isError);
        if (isError) {
            console.error(`[Flasher] ${message}`);
        } else {
            console.log(`[Flasher] ${message}`);
        }
    }

    /**
     * 输出进度（同时兼容上游 progress 回调参数与 dsv4 的 onProgress 属性）
     */
    emitProgress(event, progress) {
        progress?.(event);
        if (this.onProgress) this.onProgress(event);
    }
}

function assertProgramStatus(response, address) {
    const status = response.payload[0];
    if (status === undefined) {
        throw new Error(`program 0x${address.toString(16)} returned no status`);
    }
    if (status !== 0) {
        throw new Error(`program 0x${address.toString(16)} rejected by BootROM (status 0x${hexByte(status)})`);
    }
}

export { ChipDatabase } from './device.js';
export { CMD };

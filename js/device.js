/**
 * device.js - 芯片数据库与配置寄存器解析
 * 移植自 wchisp-web/src/device.ts
 */

import { readLe32 } from './protocol.js';

export class ChipDatabase {
    constructor(families) {
        // Note: resolved in the body (not as a default parameter) because default
        // parameters referencing a forward-declared const get miscompiled by some
        // minifiers (oxc/Vite 8), producing "this.families is not iterable".
        this.families = families ?? BUILTIN_CHIPS;
    }

    static fromJson(value) {
        if (Array.isArray(value)) return new ChipDatabase(normalizeFamilies(value));
        const obj = value;
        return new ChipDatabase(normalizeFamilies(obj?.families ?? obj?.chips ?? []));
    }

    /**
     * 根据 chipId 和 deviceType 查找芯片
     * @returns {object|undefined}
     */
    find(chipId, deviceType) {
        for (const matchFamily of [true, false]) {
            for (const family of this.families) {
                if (matchFamily && (family.deviceType & 0xff) !== (deviceType & 0xff)) continue;
                for (const variant of family.variants) {
                    if (!matchFamily && ((variant.deviceType ?? family.deviceType) & 0xff) !== (deviceType & 0xff)) {
                        continue;
                    }
                    const ids = variant.altChipIds === '*' ? [] : variant.altChipIds ?? [];
                    if (variant.altChipIds === '*' || variant.chipId === chipId || ids.includes(chipId)) {
                        return mergeFamilyChip(family, variant);
                    }
                }
            }
        }
        return undefined;
    }
}

/**
 * 解析配置寄存器（用于展示）
 */
export function explainConfig(raw, registers = []) {
    const out = [];
    for (const reg of registers) {
        if (raw.length < reg.offset + 4) continue;
        const value = readLe32(raw, reg.offset);
        out.push({
            name: reg.name,
            offset: reg.offset,
            value,
            explanation: lookupExplanation(value, reg.explanation),
            fields: (reg.fields ?? []).map(f => {
                const [hi, lo] = f.bitRange;
                const width = hi - lo + 1;
                const fv = (value >>> lo) & (width >= 32 ? 0xffffffff : (2 ** width) - 1);
                return { name: f.name, range: f.bitRange, value: fv >>> 0, explanation: lookupExplanation(fv >>> 0, f.explanation) };
            }),
        });
    }
    return out;
}

/**
 * 最小擦除扇区数
 */
export function minEraseSectorNumber(chip, deviceType) {
    if (chip?.minEraseSectors) return chip.minEraseSectors;
    const dt = chip?.deviceType ?? deviceType ?? 0;
    return dt === 0x11 || dt === 0x12 ? 4 : 8;
}

/**
 * 芯片显示名称
 */
export function chipDisplayName(chip, chipId, deviceType) {
    return chip
        ? `${chip.name}[0x${hex2(chip.chipId)}${hex2(chip.deviceType)}]`
        : `Unknown[0x${hex2(chipId)}${hex2(deviceType)}]`;
}

function mergeFamilyChip(family, chip) {
    return {
        ...chip,
        mcuType: chip.mcuType ?? family.mcuType,
        deviceType: chip.deviceType ?? family.deviceType,
        supportUsb: chip.supportUsb ?? family.supportUsb,
        supportSerial: chip.supportSerial ?? family.supportSerial,
        supportNet: chip.supportNet ?? family.supportNet,
        configRegisters: [...(family.configRegisters ?? []), ...(chip.configRegisters ?? [])],
    };
}

function lookupExplanation(value, map) {
    if (!map) return undefined;
    const keys = [`0x${value.toString(16).toUpperCase()}`, `0x${value.toString(16)}`, String(value), '_'];
    for (const k of keys) if (map[k] !== undefined) return map[k];
    return undefined;
}

function hex2(n) {
    return (n & 0xff).toString(16).padStart(2, '0');
}

const basicConfig = [
    {
        offset: 0,
        name: 'RDPR_USER',
        reset: 0x9f605aa5,
        fields: [
            { name: 'RDPR', bitRange: [7, 0], explanation: { '0xA5': 'Unprotected', '_': 'Protected' } },
            { name: 'IWDG_SW', bitRange: [16, 16] },
            { name: 'STOP_RST', bitRange: [17, 17] },
            { name: 'STANDBY_RST', bitRange: [18, 18] },
        ],
    },
    { offset: 4, name: 'DATA' },
    { offset: 8, name: 'WRP', explanation: { '0xFFFFFFFF': 'Unprotected' } },
];

function bleConfig(userReset) {
    return [
        { offset: 0, name: 'RESERVED', reset: 0xffffffff },
        { offset: 4, name: 'WPROTECT', reset: 0xffffffff },
        {
            offset: 8,
            name: 'USER_CFG',
            reset: userReset,
            enableDebug: 0x4fff0fdd,
            fields: [
                { name: 'CFG_RESET_EN', bitRange: [3, 3] },
                { name: 'CFG_DEBUG_EN', bitRange: [4, 4] },
                { name: 'CFG_BOOT_EN', bitRange: [6, 6] },
                { name: 'CFG_ROM_READ', bitRange: [7, 7] },
            ],
        },
    ];
}

const ch58Config = bleConfig(0xd50fff4f);
const ch59Config = bleConfig(0x4fff0f4d);

const ch32h417Config = [
    {
        offset: 0,
        name: 'RDPR_USER',
        reset: 0x00ff5aa5,
        fields: [
            { name: 'RDPR', bitRange: [7, 0], explanation: { '0xA5': 'Unprotected', '_': 'Protected' } },
            { name: 'IWDG_SW', bitRange: [16, 16] },
            { name: 'USBFSDLEN', bitRange: [22, 22] },
            { name: 'USARTDLEN', bitRange: [23, 23] },
        ],
    },
    {
        offset: 4,
        name: 'DATA',
        reset: 0xff00ff00,
        fields: [
            { name: 'DATA0', bitRange: [7, 0] },
            { name: 'DATA1', bitRange: [23, 16] },
        ],
    },
    { offset: 8, name: 'WRP01', reset: 0xffffffff, explanation: { '0xFFFFFFFF': 'Unprotected', '_': 'Some 4K sections are protected' } },
    { offset: 12, name: 'WRP23', reset: 0xffffffff, explanation: { '0xFFFFFFFF': 'Unprotected', '_': 'Some 4K sections are protected' } },
];

export function normalizeFamilies(families) {
    return families.map(f => ({
        ...f,
        deviceType: f.deviceType & 0xff,
        mcuType: f.mcuType & 0xff,
        variants: (f.variants ?? []).map(c => ({
            ...c,
            deviceType: (c.deviceType ?? f.deviceType) & 0xff,
            mcuType: (c.mcuType ?? f.mcuType) & 0xff,
        })),
    }));
}

export const BUILTIN_CHIPS = normalizeFamilies([
    {
        name: 'CH32V20x', mcuType: 0x02, deviceType: 0x12, supportUsb: true, supportSerial: true,
        variants: [
            { name: 'CH32V203', chipId: 0x20, deviceType: 0x12, flashSize: 64 * 1024 },
            { name: 'CH32V208', chipId: 0x21, deviceType: 0x12, flashSize: 128 * 1024 },
        ],
        configRegisters: basicConfig,
    },
    {
        name: 'CH32V30x', mcuType: 0x00, deviceType: 0x10, supportUsb: true, supportSerial: true,
        variants: [
            { name: 'CH32V307', chipId: 0x70, deviceType: 0x17, flashSize: 256 * 1024, eepromSize: 0 },
            { name: 'CH32V305', chipId: 0x70, deviceType: 0x15, flashSize: 256 * 1024, eepromSize: 0 },
        ],
        configRegisters: basicConfig,
    },
    {
        name: 'CH55x', mcuType: 0x05, deviceType: 0x11, supportUsb: true, supportSerial: true,
        variants: [
            { name: 'CH552', chipId: 0x52, deviceType: 0x11, flashSize: 16 * 1024, eepromSize: 128 },
            { name: 'CH554', chipId: 0x54, deviceType: 0x11, flashSize: 16 * 1024, eepromSize: 128 },
            { name: 'CH559', chipId: 0x59, deviceType: 0x11, flashSize: 56 * 1024, eepromSize: 1024 },
        ],
        configRegisters: basicConfig,
    },
    {
        name: 'CH57x', mcuType: 0x08, deviceType: 0x18, supportUsb: true, supportSerial: true,
        variants: [
            { name: 'CH573', chipId: 0x73, deviceType: 0x18, flashSize: 448 * 1024 },
            { name: 'CH579', chipId: 0x79, deviceType: 0x18, flashSize: 448 * 1024 },
        ],
        configRegisters: basicConfig,
    },
    {
        name: 'CH58x', mcuType: 0x08, deviceType: 0x18, supportUsb: true, supportSerial: true,
        variants: [
            { name: 'CH582', chipId: 0x82, deviceType: 0x18, flashSize: 448 * 1024 },
        ],
        configRegisters: basicConfig,
    },
    {
        name: 'CH59x', mcuType: 0x08, deviceType: 0x18, supportUsb: true, supportSerial: true,
        variants: [
            { name: 'CH592', chipId: 0x92, deviceType: 0x18, flashSize: 448 * 1024 },
        ],
        configRegisters: basicConfig,
    },
    {
        name: 'CH58x', mcuType: 0x06, deviceType: 0x16, supportUsb: true, supportSerial: true,
        variants: [
            { name: 'CH582', chipId: 0x82, deviceType: 0x16, flashSize: 448 * 1024, eepromSize: 32 * 1024, eepromStartAddr: 448 * 1024 },
            { name: 'CH584', chipId: 0x84, deviceType: 0x16, flashSize: 448 * 1024, eepromSize: 32 * 1024, eepromStartAddr: 448 * 1024 },
        ],
        configRegisters: ch58Config,
    },
    {
        name: 'CH59x', mcuType: 0x12, deviceType: 0x22, supportUsb: true, supportSerial: true,
        variants: [
            { name: 'CH592', chipId: 0x92, deviceType: 0x22, flashSize: 448 * 1024, eepromSize: 32 * 1024 },
        ],
        configRegisters: ch59Config,
    },
    {
        name: 'CH32H417', mcuType: 0x18, deviceType: 0x28, supportUsb: true, supportSerial: true, supportNet: false,
        variants: [
            { name: 'CH32H417QEU6', chipId: 0x70, deviceType: 0x28, flashSize: 960 * 1024 },
        ],
        configRegisters: ch32h417Config,
    },
]);

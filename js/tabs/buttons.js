/**
 * buttons.js - 按键 Tab（26 键组合键重映射 + 按键消抖时间）
 *
 * 两块可写配置：
 *   - 按键映射（组 4 button_map，104 字节 = 26 × uint32 位掩码）：
 *     表格每行只显示一行「当前映射摘要」，点击摘要按钮弹出居中多选面板，
 *     可勾选 0 个（禁用）、1 个、或多个 DS4 逻辑功能（单键触发组合键）；
 *   - 按键消抖（组 2 gamepad_settings 的第 6 字节 debounce_ms，0~50ms）。
 * 两块分别 markDirty(4) / markDirty(2)，互不覆盖。
 */

import { t } from '../i18n/index.js';
import {
    PHYSICAL_BUTTONS,
    DS4_LOGICAL_BUTTONS,
    DEFAULT_BUTTON_MASKS,
    DS4_LOGICAL_MASK_ALL,
    ds4BtnBit,
    formatButtonMask,
} from './button_map.js';
import {
    physicalIconKey,
    logicalIconKey,
    iconImg,
    iconTag,
    fillMaskTags,
} from '../utils/button_icons.js';

// 配置组与消抖边界（与固件 Config/config.h 严格一致）
const GROUP_GAMEPAD_SETTINGS = 2;
const GROUP_BUTTON_MAP = 4;
const DEBOUNCE_MAX_MS = 50;
const DEBOUNCE_DEFAULT_MS = 4;

// 标签芯片样式改由全局 CSS 的 .ds-pick / .ds-pick.is-selected 承担，
// 选中态需要联动图标着色（浅色变黑 / 深色变白），内联样式做不到，故不在 JS 里写死。

// 弹窗内按逻辑分组展示 18 个功能位（bit 序号与固件 Ds4LogicalButton 一致）
const PICKER_GROUPS = [
    { get title() { return t('buttons.groupDpad'); }, bits: [1, 2, 3, 4] },
    { get title() { return t('buttons.groupFace'); }, bits: [5, 6, 7, 8] },
    { get title() { return t('buttons.groupShoulder'); }, bits: [9, 10, 11, 12] },
    { get title() { return t('buttons.groupSystem'); }, bits: [13, 14, 15, 16, 17, 18] },
];

function getPhysShortName(bit) {
    if (bit === 0) return t('buttons.dpadShortUp');
    if (bit === 1) return t('buttons.dpadShortRight');
    if (bit === 2) return t('buttons.dpadShortDown');
    if (bit === 3) return t('buttons.dpadShortLeft');
    const rest = [
        '□', '×', '○', '△',
        'L1', 'R1', 'L2', 'R2',
        'L3', 'R3',
        'PS', 'Share', 'Options', 'Touchpad',
        'BTN1', 'BTN2', 'BTN3', 'BTN4', 'BTN5', 'BTN6', 'BTN7', 'BTN8',
    ];
    return rest[bit - 4] || '';
}

// 遮罩与弹窗卡片样式统一交给全局 CSS 的 .combo-picker-overlay / .combo-picker-card
// （磨砂遮罩、圆角、微阴影随主题走；层级 z-index:900 高于 .dialog-overlay(100) 与 .boot-error(300)）

/**
 * 渲染按键 Tab
 * @param {HTMLElement} container
 * @param {Object} model - 配置模型（共享 config.js 的 model 实例）
 * @param {Object} ctx - { markDirty(groupId) }
 */
export function renderButtonsTab(container, model, ctx) {
    container.innerHTML = '';

    // 顶部提示
    const banner = document.createElement('div');
    banner.className = 'notice-banner';
    banner.innerHTML = t('buttons.bannerHtml');
    container.appendChild(banner);

    // 按键消抖时间设置（组 2）
    container.appendChild(renderDebounceCard(model, ctx));

    // 26 键组合键映射表格（组 4）
    container.appendChild(renderMappingCard(model, ctx));
}

//--------------------------------------------------------------------+
// 26 键组合键映射卡片（组 4 button_map，104 字节位掩码）
//   每行两列：左=50px 物理键图标 + 精简键名，右=直接展示 50px 映射图标（点击弹窗编辑）
//--------------------------------------------------------------------+
/**
 * 渲染一行「映射功能」的 50px 图标组。
 * 掩码为 0（禁用）时改渲染一枚禁用药囊占位，点击同样能把面板打开。
 * @param {HTMLElement} el - .ds-btn-tags 容器
 * @param {number} mask - DS4 逻辑位掩码
 */
function renderMapIcons(el, mask) {
    el.textContent = '';
    const m = Number(mask) >>> 0;

    let count = 0;
    for (const fb of DS4_LOGICAL_BUTTONS) {
        if (!((m >>> fb.bit) & 1)) continue;
        el.appendChild(iconTag(logicalIconKey(fb.bit), fb.short, { size: 50 }));
        count++;
    }

    if (count === 0) {
        const empty = document.createElement('span');
        empty.className = 'ds-btn-empty';
        empty.textContent = t('buttons.noneDisabled');
        el.appendChild(empty);
    }
}

function renderMappingCard(model, ctx) {
    // 初始化容错：字段缺失/长度不对时回落到出厂映射
    if (!Array.isArray(model.buttonMap) || model.buttonMap.length !== PHYSICAL_BUTTONS.length) {
        model.buttonMap = [...DEFAULT_BUTTON_MASKS];
    }

    const markDirty = (ctx && typeof ctx.markDirty === 'function')
        ? ctx.markDirty
        : () => {};

    const card = document.createElement('div');
    card.className = 'section-card';

    // 标题行：左标题 + 右 [恢复默认映射]
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;';

    const title = document.createElement('h3');
    title.textContent = t('buttons.cardTitle');
    title.style.cssText = 'margin:0;';
    head.appendChild(title);

    const resetBtn = document.createElement('button');
    resetBtn.className = 'btn';
    resetBtn.textContent = t('buttons.resetDefaults');
    head.appendChild(resetBtn);
    card.appendChild(head);

    const hint = document.createElement('p');
    hint.className = 'placeholder-text';
    hint.textContent = t('buttons.hintText');
    card.appendChild(hint);

    const table = document.createElement('table');
    table.className = 'ds-map-table';

    const thead = document.createElement('thead');
    thead.innerHTML = `
        <tr>
            <th>${t('buttons.colPhysical')}</th>
            <th>${t('buttons.colMapped')}</th>
        </tr>
    `;
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    const refreshers = [];

    PHYSICAL_BUTTONS.forEach((item, index) => {
        const tr = document.createElement('tr');

        // ---- 第 1 列：50px 图标 + 精简键名 + bit/引脚（完整原名走 title） ----
        const tdPhys = document.createElement('td');
        tdPhys.className = 'ds-phys-td';

        const physBox = document.createElement('div');
        physBox.className = 'ds-phys-cell';
        physBox.title = item.name;      // 悬浮查看完整说明（如「十字键上 (UP)」）

        const cellIcon = iconImg(physicalIconKey(item.bit), { size: 50 });
        if (cellIcon) {
            cellIcon.classList.add('ds-phys-icon');
            physBox.appendChild(cellIcon);
        }

        const textBox = document.createElement('span');
        // BTN1~BTN8 没有图标素材：不插等宽占位（会把纯文字块顶偏），
        // 改用 is-no-icon 让名称与位号整体居中
        textBox.className = cellIcon ? 'ds-phys-text' : 'ds-phys-text is-no-icon';

        const nameEl = document.createElement('span');
        nameEl.className = 'ds-phys-name';
        nameEl.textContent = getPhysShortName(item.bit) || item.name;

        const pinEl = document.createElement('span');
        pinEl.className = 'ds-phys-meta';
        pinEl.textContent = `bit${item.bit} · ${item.pin}`;

        textBox.appendChild(nameEl);
        textBox.appendChild(pinEl);
        physBox.appendChild(textBox);
        tdPhys.appendChild(physBox);
        tr.appendChild(tdPhys);

        // ---- 第 2 列：无边框的映射图标组 + 自定义指示点 ----
        const tdMap = document.createElement('td');
        tdMap.className = 'ds-map-td';

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'ds-map-trigger';
        trigger.dataset.index = String(index);
        trigger.setAttribute('aria-label', t('buttons.editAria', { name: item.name }));

        const triggerLabel = document.createElement('span');
        triggerLabel.className = 'ds-btn-tags';

        const customDot = document.createElement('span');
        customDot.className = 'ds-custom-dot';
        customDot.title = t('buttons.customizedTitle');

        trigger.appendChild(triggerLabel);
        trigger.appendChild(customDot);
        trigger.addEventListener('click', () => openComboPickerModal(index, model, markDirty, refresh));
        tdMap.appendChild(trigger);
        tr.appendChild(tdMap);

        // 刷新本行：50px 映射图标组 / 禁用占位 / 自定义圆点
        function refresh() {
            const m = (Number(model.buttonMap[index]) & DS4_LOGICAL_MASK_ALL) >>> 0;
            const def = (Number(DEFAULT_BUTTON_MASKS[index]) & DS4_LOGICAL_MASK_ALL) >>> 0;
            const custom = (m !== def);

            renderMapIcons(triggerLabel, m);

            trigger.dataset.mask = String(m);
            trigger.title = t('buttons.clickEditTitle', { desc: formatButtonMask(m) });
            trigger.classList.toggle('is-custom', custom);
            trigger.classList.toggle('is-disabled', m === 0);
        }
        refresh();
        refreshers.push(refresh);

        tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    card.appendChild(table);

    // 恢复默认映射：复位 model 与全部 26 行（只标脏，不直接写 Flash）
    resetBtn.addEventListener('click', () => {
        model.buttonMap = [...DEFAULT_BUTTON_MASKS];
        for (const fn of refreshers) fn();
        markDirty(GROUP_BUTTON_MAP);
    });

    return card;
}

//--------------------------------------------------------------------+
// 居中多选组合弹窗
//   芯片点击即时翻转对应 bit → 刷新弹窗芯片/预览条 + 表格该行按钮 + markDirty(4)
//   关闭：完成 / × / 点遮罩空白 / Esc（关闭时移除 keydown 监听）
//--------------------------------------------------------------------+
function openComboPickerModal(index, model, markDirty, onApply) {
    const phys = PHYSICAL_BUTTONS[index];
    const notify = (typeof onApply === 'function') ? onApply : () => {};

    const overlay = document.createElement('div');
    overlay.className = 'combo-picker-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

    const card = document.createElement('div');
    card.className = 'combo-picker-card';

    // ---- 头部：图标 + 标题 + 副标（bit/引脚） + 关闭 ----
    const head = document.createElement('div');
    head.className = 'combo-picker-head';

    const titleBox = document.createElement('div');
    titleBox.className = 'combo-picker-title-box';

    const titleRow = document.createElement('div');
    titleRow.className = 'combo-picker-title-row';

    const headIcon = iconImg(physicalIconKey(phys.bit), { size: 30 });
    if (headIcon) {
        headIcon.classList.add('ds-picker-icon');
        titleRow.appendChild(headIcon);
    }

    const title = document.createElement('h3');
    title.className = 'combo-picker-title';
    title.textContent = t('buttons.modalTitle', { name: phys.name });
    titleRow.appendChild(title);

    const sub = document.createElement('span');
    sub.className = 'combo-picker-sub';
    sub.textContent = `bit${phys.bit} · ${phys.pin}`;

    titleBox.appendChild(titleRow);
    titleBox.appendChild(sub);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'combo-picker-close';
    closeBtn.textContent = '×';
    closeBtn.title = t('buttons.closeEsc');

    head.appendChild(titleBox);
    head.appendChild(closeBtn);
    card.appendChild(head);

    // ---- 当前组合实时预览条 ----
    const preview = document.createElement('div');
    preview.className = 'combo-picker-preview';

    const previewLabel = document.createElement('span');
    previewLabel.className = 'combo-picker-preview-label';
    previewLabel.textContent = t('buttons.currentOutput');

    const previewValue = document.createElement('span');
    previewValue.className = 'ds-btn-tags combo-picker-preview-value';

    preview.appendChild(previewLabel);
    preview.appendChild(previewValue);
    card.appendChild(preview);

    // ---- 4 个分组 × 18 枚芯片 ----
    const chips = [];
    for (const group of PICKER_GROUPS) {
        const section = document.createElement('div');
        section.className = 'combo-picker-group';

        const groupLabel = document.createElement('div');
        groupLabel.className = 'combo-picker-group-title';
        groupLabel.textContent = group.title;

        const wrap = document.createElement('div');
        wrap.className = 'combo-picker-chips';

        for (const bitNo of group.bits) {
            const fb = DS4_LOGICAL_BUTTONS.find((x) => x.bit === bitNo);
            if (!fb) continue;

            const bit = ds4BtnBit(fb.bit);
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'ds-pick ds-pick-circle';
            chip.dataset.bit = String(fb.bit);
            chip.title = fb.label;
            chip.setAttribute('aria-pressed', 'false');
            chip._bit = bit;
            // 18 个逻辑位全部有图标 → 一律渲染成 44px 正圆按钮；
            // 图标本身就把键名画在环内，不再叠文字。
            chip.appendChild(iconTag(logicalIconKey(fb.bit), fb.short, { size: 50 }));
            chip.addEventListener('click', () => toggle(bit));
            chips.push(chip);
            wrap.appendChild(chip);
        }

        section.appendChild(groupLabel);
        section.appendChild(wrap);
        card.appendChild(section);
    }

    // ---- 底部操作栏 ----
    const footer = document.createElement('div');
    footer.className = 'combo-picker-footer';

    const leftGroup = document.createElement('div');
    leftGroup.className = 'combo-picker-footer-left';

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btn';
    clearBtn.textContent = t('buttons.clearDisabled');
    clearBtn.addEventListener('click', () => {
        model.buttonMap[index] = 0;
        refresh();
        markDirty(GROUP_BUTTON_MAP);
    });

    const resetOneBtn = document.createElement('button');
    resetOneBtn.type = 'button';
    resetOneBtn.className = 'btn';
    resetOneBtn.textContent = t('buttons.resetOneDefault');
    resetOneBtn.addEventListener('click', () => {
        model.buttonMap[index] = DEFAULT_BUTTON_MASKS[index] >>> 0;
        refresh();
        markDirty(GROUP_BUTTON_MAP);
    });

    const doneBtn = document.createElement('button');
    doneBtn.type = 'button';
    doneBtn.className = 'btn-primary';
    doneBtn.textContent = t('buttons.done');
    doneBtn.addEventListener('click', () => close());

    leftGroup.appendChild(clearBtn);
    leftGroup.appendChild(resetOneBtn);
    footer.appendChild(leftGroup);
    footer.appendChild(doneBtn);
    card.appendChild(footer);

    overlay.appendChild(card);

    //------------------------------------------------------------------
    // 状态刷新与关闭
    //------------------------------------------------------------------
    function currentMask() {
        return (Number(model.buttonMap[index]) & DS4_LOGICAL_MASK_ALL) >>> 0;
    }

    function toggle(bit) {
        model.buttonMap[index] = ((currentMask() ^ bit) & DS4_LOGICAL_MASK_ALL) >>> 0;
        refresh();
        markDirty(GROUP_BUTTON_MAP);
    }

    function refresh() {
        const m = currentMask();
        for (const chip of chips) {
            const on = (m & chip._bit) !== 0;
            chip.classList.toggle('is-selected', on);
            chip.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        fillMaskTags(previewValue, 'logical', m, t('buttons.noneDisabled'), (bit) => {
            const fb = DS4_LOGICAL_BUTTONS.find((x) => x.bit === bit);
            return fb ? fb.short : `bit${bit}`;
        });
        notify();   // 同步表格该行的触发按钮（图标组 / 配色 / 边框）
        return m;
    }

    let closed = false;
    function close() {
        if (closed) return;
        closed = true;
        document.removeEventListener('keydown', onKeydown);
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }

    function onKeydown(ev) {
        if (ev.key === 'Escape' || ev.key === 'Esc') close();
    }

    closeBtn.addEventListener('click', () => close());
    overlay.addEventListener('click', (ev) => {
        if (ev.target === overlay) close();   // 点遮罩空白关闭；点卡片内部不关
    });

    refresh();
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKeydown);

    return close;
}

//--------------------------------------------------------------------+
// 按键消抖时间卡片（0~50ms，写 gamepad_settings 的第 6 字节）
//--------------------------------------------------------------------+
function renderDebounceCard(model, ctx) {
    // 初始化容错：model 未连接过 / 字段被置空时回落到出厂默认
    if (!Number.isFinite(model.debounceMs)) model.debounceMs = DEBOUNCE_DEFAULT_MS;

    const markDirty = (ctx && typeof ctx.markDirty === 'function')
        ? ctx.markDirty
        : () => {};

    const card = document.createElement('div');
    card.className = 'section-card';

    const title = document.createElement('h3');
    title.textContent = t('buttons.debounceTitle');
    card.appendChild(title);

    const row = document.createElement('div');
    row.className = 'config-row';

    const labelEl = document.createElement('span');
    labelEl.className = 'config-label';
    labelEl.textContent = t('buttons.debounceLabel');
    row.appendChild(labelEl);

    const input = document.createElement('div');
    input.className = 'config-input';

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = String(DEBOUNCE_MAX_MS);
    slider.step = '1';
    slider.value = String(model.debounceMs);

    const stepper = document.createElement('div');
    stepper.className = 'number-stepper';
    const num = document.createElement('input');
    num.type = 'number';
    num.min = '0';
    num.max = String(DEBOUNCE_MAX_MS);
    num.step = '1';
    num.value = String(model.debounceMs);
    stepper.appendChild(num);

    const rangeEl = document.createElement('span');
    rangeEl.className = 'config-range';
    rangeEl.textContent = t('buttons.debounceRange', { max: DEBOUNCE_MAX_MS });

    // 0~50 整数钳位：越界值固件会判 INVALID_DATA，这里先在 UI 侧收口
    const clamp = (v) => Math.min(DEBOUNCE_MAX_MS, Math.max(0, Math.round(v)));
    const apply = (v) => {
        const raw = Number.isFinite(v) ? v : model.debounceMs;
        model.debounceMs = clamp(raw);
        slider.value = String(model.debounceMs);
        num.value = String(model.debounceMs);
        markDirty(GROUP_GAMEPAD_SETTINGS);
    };

    slider.addEventListener('input', () => apply(parseInt(slider.value, 10)));
    num.addEventListener('change', () => {
        if (num.value === '') { num.value = String(model.debounceMs); return; }
        // 用 Number() 而非 parseInt()：手输 "4.6" 时按四舍五入取 5，
        // 与 buildGamepadSettingsBytes() 的 Math.round 口径保持一致。
        const v = Number(num.value);
        apply(Number.isFinite(v) ? v : model.debounceMs);
    });

    input.appendChild(slider);
    input.appendChild(stepper);
    input.appendChild(rangeEl);
    row.appendChild(input);
    card.appendChild(row);

    const hint = document.createElement('p');
    hint.className = 'placeholder-text';
    hint.textContent = t('buttons.debounceHint');
    card.appendChild(hint);

    return card;
}

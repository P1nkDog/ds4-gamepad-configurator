/**
 * sidebar.js - 侧边栏组件
 * 渲染主导航（垂直发光 Radio）、主题切换与双语切换开关
 */

import { onLangChange, t, toggleLang } from '../i18n/index.js';
import { isConfigBusy } from '../pages/config.js';
import { isFlashBusy } from '../pages/flash.js';

const THEME_STORAGE_KEY = 'ds4-theme';

/**
 * 渲染侧边栏导航
 * @param {Array<{id:string, label:string}>} pages
 * @param {string} currentPage
 * @param {Function} onNavigate - (pageId) => void
 */
export function renderSidebarNav(pages, currentPage, onNavigate) {
    const nav = document.getElementById('sidebar-nav');
    nav.innerHTML = '';

    const container = document.createElement('div');
    container.className = 'radio-container';
    container.style.setProperty('--total-radio', String(pages.length));

    pages.forEach((page, index) => {
        const input = document.createElement('input');
        input.type = 'radio';
        input.id = `nav-${page.id}`;
        input.name = 'sidebar-nav';
        input.checked = page.id === currentPage;

        const label = document.createElement('label');
        label.htmlFor = `nav-${page.id}`;
        label.textContent = page.label;

        container.appendChild(input);
        container.appendChild(label);
    });

    const gliderWrap = document.createElement('div');
    gliderWrap.className = 'glider-container';
    const glider = document.createElement('div');
    glider.className = 'glider';
    gliderWrap.appendChild(glider);
    container.appendChild(gliderWrap);

    nav.appendChild(container);

    // 点击切换页面
    container.addEventListener('click', (event) => {
        const target = event.target.closest('label');
        if (!target) return;
        const input = document.getElementById(target.htmlFor);
        if (!input) return;
        input.checked = true;
        onNavigate(input.id.replace('nav-', ''));
    });
}

/**
 * 更新导航选中状态
 * @param {string} currentPage
 */
export function updateSidebarNav(currentPage) {
    const nav = document.getElementById('sidebar-nav');
    const input = nav?.querySelector(`input#nav-${currentPage}`);
    if (input) input.checked = true;
}

/**
 * 获取当前主题
 *
 * 判定顺序：
 * 1. localStorage['ds4-theme'] 为 'dark' / 'light' → 直接采用（记忆优先）
 * 2. 无存储偏好、存储不可用或值非法 → 一律 'dark'（默认深色，不再跟随系统浅色偏好）
 * 3. 若内联脚本已在 <html> 上写好 data-theme，则以其为最终兜底，避免首屏与初始化不一致
 * @returns {'light'|'dark'}
 */
export function getCurrentTheme() {
    let saved = null;
    try {
        saved = localStorage.getItem(THEME_STORAGE_KEY);
    } catch {
        // 隐私模式 / 存储被禁用：忽略，走默认深色
    }
    if (saved === 'dark' || saved === 'light') return saved;

    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'light') return 'light';
    return 'dark';
}

/**
 * 应用主题到文档与左下角开关
 *
 * data-theme 始终显式写入（'dark' / 'light'），与 #input.checked 严格保持一致：
 * CSS 仅用 [data-theme="dark"] 做深色覆盖，:root 即浅色，因此写入 'light' 不会破坏浅色渲染。
 * @param {'light'|'dark'} theme
 */
export function applyTheme(theme) {
    const next = theme === 'light' ? 'light' : 'dark';
    const input = document.getElementById('input');
    if (input) input.checked = next === 'dark';
    document.documentElement.setAttribute('data-theme', next);
}

/**
 * 初始化主题：写入首屏主题、同步开关，并绑定切换事件
 */
export function initTheme() {
    applyTheme(getCurrentTheme());

    const input = document.getElementById('input');
    if (input) {
        input.addEventListener('change', () => {
            const theme = input.checked ? 'dark' : 'light';
            try {
                localStorage.setItem(THEME_STORAGE_KEY, theme);
            } catch {
                // 存储不可用：本次会话仍生效，仅无法记忆
            }
            applyTheme(theme);
        });
    }
}

/**
 * 同步语言切换按钮的文本与无障碍提示
 * @param {HTMLButtonElement} btn
 */
function syncLangSwitchBtn(btn) {
    if (!btn) return;
    const busy = isFlashBusy() || isConfigBusy();
    btn.textContent = t('lang.toggleText');
    btn.disabled = busy;
    btn.setAttribute('aria-label', t('lang.toggleLabel'));
    btn.setAttribute('title', busy ? t('lang.busyLockedTitle') : t('lang.toggleTitle'));
}

/**
 * 初始化左下角语言切换按钮（不刷新页面切换中英文）
 */
export function initLangSwitch() {
    const btn = document.getElementById('lang-switch-btn');
    if (!btn) return;
    syncLangSwitchBtn(btn);
    btn.addEventListener('click', () => {
        if (isFlashBusy() || isConfigBusy()) return;
        toggleLang();
    });
    onLangChange(() => syncLangSwitchBtn(btn));
}

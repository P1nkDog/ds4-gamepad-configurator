/**
 * app.js - 主入口：页面路由、初始化、无刷新双语切换
 *
 * SPA 模式：侧边栏菜单切换页面，无刷新。
 * 页面切换断开连接逻辑（需求文档）：
 * - 进入配置页面 → 自动断开 → 需要重新连接（按配置模式连接）
 * - 进入固件烧录页面 → 自动断开 → 需要重新连接（按烧录模式连接）
 * - 进入欢迎/文档页面 → 不影响连接
 *
 * 语言切换重绘逻辑：
 * - 仅刷新侧边栏标签与当前页面 DOM，绝不调用 disconnectConfig / disconnectFlash，保持设备连接
 */

import { applyStaticI18n, onLangChange } from './i18n/index.js';
import { initLangSwitch, initTheme, renderSidebarNav, updateSidebarNav } from './components/sidebar.js';
import { renderHomePage } from './pages/home.js';
import { renderConfigPage, disconnectConfig, isConfigBusy } from './pages/config.js';
import { renderFlashPage, disconnectFlash, isFlashBusy } from './pages/flash.js';
import { renderDocsPage } from './pages/docs.js';
import { t } from './i18n/index.js';

let currentPage = 'home';

/**
 * 获取按当前语言生成的页面路由表
 * @returns {Array<{id:string, label:string, render:Function}>}
 */
function getPages() {
    return [
        { id: 'home', label: t('nav.home'), render: renderHomePage },
        { id: 'config', label: t('nav.config'), render: renderConfigPage },
        { id: 'flash', label: t('nav.flash'), render: renderFlashPage },
        { id: 'docs', label: t('nav.docs'), render: renderDocsPage },
    ];
}

/**
 * 页面导航
 * @param {string} pageId
 */
async function navigateTo(pageId) {
    // 进入配置/烧录页面时自动断开所有连接（需按对应模式重新连接）
    if (pageId === 'config' || pageId === 'flash') {
        await Promise.all([disconnectConfig(), disconnectFlash()]);
    }

    currentPage = pageId;
    updateSidebarNav(pageId);

    const page = getPages().find((p) => p.id === pageId);
    const container = document.getElementById('main-content');
    container.innerHTML = '';
    if (page) page.render(container);
}

/**
 * 语言切换时原地重绘侧边栏与当前页面（不断开现有串口/WebUSB 连接）
 */
function rerenderCurrentPage() {
    if (isFlashBusy() || isConfigBusy()) return;
    const pages = getPages();
    renderSidebarNav(pages, currentPage, navigateTo);

    const page = pages.find((p) => p.id === currentPage);
    const container = document.getElementById('main-content');
    if (page && container) {
        page.render(container, { preserveState: true });
    }
}

/**
 * 处理启动提示
 * - 安全上下文（http://localhost 或 HTTPS）：正常启动，移除提示
 * - 非安全上下文（如 file://）：保留提示，说明需通过本地服务器访问
 */
function handleBootError() {
    const bootError = document.getElementById('boot-error');
    if (!bootError) return;

    if (window.isSecureContext) {
        bootError.remove();
        return;
    }

    // 非安全上下文：模块虽已加载，但 Web Serial/WebUSB 不可用
    const closeBtn = document.getElementById('boot-error-close');
    if (closeBtn) {
        closeBtn.addEventListener('click', () => {
            bootError.style.display = 'none';
        });
    }
}

/**
 * 初始化应用
 */
function initApp() {
    applyStaticI18n();
    handleBootError();
    initTheme();
    initLangSwitch();
    onLangChange(() => rerenderCurrentPage());
    renderSidebarNav(getPages(), currentPage, navigateTo);
    navigateTo(currentPage);
}

document.addEventListener('DOMContentLoaded', initApp);

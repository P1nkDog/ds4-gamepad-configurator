/**
 * index.js - 零依赖 ESM 中英双语引擎
 *
 * - 支持 'zh-CN' 与 'en' 双语，缺失键自动回退至 'zh-CN'
 * - 默认语言优先读取 localStorage['ds4-lang']，否则按 navigator.language 判定
 * - 兼容 Node.js 无 DOM / 无 localStorage 单元测试环境
 */

import zhCN from './zh-CN.js';
import en from './en.js';

export const SUPPORTED_LANGS = ['zh-CN', 'en'];
const LANG_STORAGE_KEY = 'ds4-lang';

const DICTS = {
    'zh-CN': zhCN,
    en,
};

const listeners = new Set();

function safeGetStorage(key) {
    try {
        if (typeof localStorage !== 'undefined' && localStorage) {
            return localStorage.getItem(key);
        }
    } catch {
        // 忽略隐私模式或无存储环境异常
    }
    return null;
}

function safeSetStorage(key, value) {
    try {
        if (typeof localStorage !== 'undefined' && localStorage) {
            localStorage.setItem(key, value);
        }
    } catch {
        // 忽略隐私模式或无存储环境异常
    }
}

/**
 * 根据存储与浏览器语言设置判定初始语言
 * @param {string|null} [savedLang]
 * @param {string|null} [navLang]
 * @returns {'zh-CN'|'en'}
 */
export function detectInitialLang(savedLang, navLang) {
    if (savedLang === 'zh-CN' || savedLang === 'en') {
        return savedLang;
    }
    const candidate = navLang !== undefined
        ? navLang
        : (typeof navigator !== 'undefined'
            ? (navigator.language || (Array.isArray(navigator.languages) ? navigator.languages[0] : ''))
            : '');
    if (typeof candidate === 'string' && candidate.trim().toLowerCase().startsWith('zh')) {
        return 'zh-CN';
    }
    return candidate ? 'en' : 'zh-CN';
}

let currentLang = detectInitialLang(safeGetStorage(LANG_STORAGE_KEY));

/**
 * 按点路径从词典对象读取字符串
 * @param {object} dict
 * @param {string} key
 * @returns {string|undefined}
 */
function lookupKey(dict, key) {
    if (!dict || typeof key !== 'string') return undefined;
    const parts = key.split('.');
    let node = dict;
    for (const part of parts) {
        if (node && typeof node === 'object' && part in node) {
            node = node[part];
        } else {
            return undefined;
        }
    }
    return typeof node === 'string' ? node : undefined;
}

/**
 * 获取当前语言代码
 * @returns {'zh-CN'|'en'}
 */
export function getLang() {
    return currentLang;
}

/**
 * 翻译指定键，缺失时回退至 zh-CN，仍缺失则返回 key 本身
 * 支持 `{name}` 占位符插值
 * @param {string} key
 * @param {Record<string, string|number>} [params]
 * @returns {string}
 */
export function t(key, params) {
    let text = lookupKey(DICTS[currentLang], key);
    if (text === undefined) {
        text = lookupKey(DICTS['zh-CN'], key);
    }
    if (text === undefined) {
        return String(key);
    }
    if (params && typeof params === 'object') {
        return text.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) => (
            Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
        ));
    }
    return text;
}

/**
 * 刷新页面内声明了 data-i18n / data-i18n-html / data-i18n-title 的静态节点
 * @param {ParentNode} [root]
 */
export function applyStaticI18n(root = typeof document !== 'undefined' ? document : null) {
    if (!root || typeof root.querySelectorAll !== 'function') return;

    root.querySelectorAll('[data-i18n]').forEach((el) => {
        const key = el.getAttribute('data-i18n');
        if (key) el.textContent = t(key);
    });
    root.querySelectorAll('[data-i18n-html]').forEach((el) => {
        const key = el.getAttribute('data-i18n-html');
        if (key) el.innerHTML = t(key);
    });
    root.querySelectorAll('[data-i18n-title]').forEach((el) => {
        const key = el.getAttribute('data-i18n-title');
        if (key) el.setAttribute('title', t(key));
    });

    if (typeof document !== 'undefined' && root === document) {
        document.documentElement.lang = currentLang === 'en' ? 'en' : 'zh-CN';
        document.title = t('app.title');
    }
}

/**
 * 切换并持久化当前语言，同步更新静态节点并通知所有订阅者
 * @param {'zh-CN'|'en'} lang
 * @returns {'zh-CN'|'en'}
 */
export function setLang(lang) {
    const next = lang === 'en' ? 'en' : 'zh-CN';
    currentLang = next;
    safeSetStorage(LANG_STORAGE_KEY, next);
    applyStaticI18n();
    for (const fn of listeners) {
        try {
            fn(next);
        } catch (err) {
            console.error('i18n listener error:', err);
        }
    }
    return next;
}

/**
 * 在中文与英文之间切换
 * @returns {'zh-CN'|'en'}
 */
export function toggleLang() {
    return setLang(currentLang === 'zh-CN' ? 'en' : 'zh-CN');
}

/**
 * 订阅语言变化事件
 * @param {(lang: 'zh-CN'|'en') => void} fn
 * @returns {() => void} 取消订阅函数
 */
export function onLangChange(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
}

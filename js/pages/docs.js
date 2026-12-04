/**
 * docs.js - 文档&支持页面（卡片索引主视图 + 二级正文阅读器，支持中英双语切换）
 *
 * 从同源 ./docs/manifest.json 动态读取文档清单，按当前语言映射对应 Markdown 原文，
 * 使用零依赖安全 GFM 引擎（js/utils/markdown.js）提供两级阅读体验：
 * 1. 一级主视图：索引卡片网格（标题 + 文件名 + 简介 + 正文开头摘录）
 * 2. 二级详情视图：双栏 Markdown 正文 + 右侧粘性 TOC 目录 + 顶栏「返回列表」
 */

import { getLang, t } from '../i18n/index.js';
import { extractMarkdownExcerpt, renderMarkdown } from '../utils/markdown.js';

const MANIFEST_URL = './docs/manifest.json';
const DEFAULT_REPO_URL = 'https://github.com/P1nkDog/ds4-gamepad-configurator';
const DEFAULT_BRANCH = 'main';

const REFRESH_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polyline points="21 4 21 9.5 15.5 9.5"></polyline>
    <path d="M18.9 15a7.5 7.5 0 1 1-1.77-7.8L21 9.5"></path>
</svg>`;

const EXTERNAL_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
    <polyline points="15 3 21 3 21 9"></polyline>
    <line x1="10" y1="14" x2="21" y2="3"></line>
</svg>`;

/** 文档渲染与摘录内存缓存：`${lang}:${file}` -> { html, headings, excerpt } */
const docCache = new Map();

let manifestData = null;
let viewMode = 'index';
let activeCategory = 'all';
let activeDocId = null;
let loadSeq = 0;
let prefetchSeq = 0;

const DOC_CATEGORIES = [
    { id: 'all', labelKey: 'docs.catAll' },
    { id: 'getting-started', labelKey: 'docs.catGettingStarted' },
    { id: 'technical', labelKey: 'docs.catTechnical' },
    { id: 'support', labelKey: 'docs.catSupport' },
    { id: 'changelog', labelKey: 'docs.catChangelog' },
];

/**
 * HTML 实体转义（用于页面局部文本安全拼装）
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * 按当前语言解析 manifest 中的多语言字段（兼容纯字符串旧格式）
 * @param {string|Record<string, string>} field
 * @param {string} [lang]
 * @returns {string}
 */
function pickLocalized(field, lang = getLang()) {
    if (typeof field === 'string') return field;
    if (field && typeof field === 'object') {
        return field[lang] || field['zh-CN'] || field.en || Object.values(field)[0] || '';
    }
    return '';
}

/**
 * 将清单条目规整为当前语言视图对象
 * @param {object} rawDoc
 * @param {string} [lang]
 * @returns {{ id: string, title: string, file: string, summary: string }}
 */
function resolveDocEntry(rawDoc, lang = getLang()) {
    return {
        id: rawDoc.id,
        category: rawDoc.category || 'technical',
        title: pickLocalized(rawDoc.title, lang),
        file: pickLocalized(rawDoc.file, lang),
        summary: pickLocalized(rawDoc.summary, lang),
    };
}

/**
 * 收集清单中所有语言版本的已知文件路径与文件到文档 ID 的映射
 * @param {object} manifest
 * @returns {{ knownFiles: Set<string>, fileToDocId: Map<string, string> }}
 */
function collectDocRoutes(manifest) {
    const knownFiles = new Set();
    const fileToDocId = new Map();
    for (const rawDoc of (manifest?.docs || [])) {
        if (typeof rawDoc.file === 'string') {
            knownFiles.add(rawDoc.file);
            fileToDocId.set(rawDoc.file, rawDoc.id);
        } else if (rawDoc.file && typeof rawDoc.file === 'object') {
            for (const filePath of Object.values(rawDoc.file)) {
                if (typeof filePath === 'string' && filePath) {
                    knownFiles.add(filePath);
                    fileToDocId.set(filePath, rawDoc.id);
                }
            }
        }
    }
    return { knownFiles, fileToDocId };
}

/** 当前打开的图片灯箱（同一时刻仅保留一个实例） */
let lightboxEl = null;
/** 灯箱的 Esc 监听器引用，关闭时必须移除，避免事件泄漏 */
let lightboxKeyHandler = null;

/**
 * 关闭图片灯箱：移除 DOM、解绑 keydown、清空引用
 */
export function closeImageLightbox() {
    if (lightboxKeyHandler) {
        document.removeEventListener('keydown', lightboxKeyHandler);
        lightboxKeyHandler = null;
    }
    if (lightboxEl && lightboxEl.parentNode) {
        lightboxEl.parentNode.removeChild(lightboxEl);
    }
    lightboxEl = null;
    document.documentElement.classList.remove('is-lightbox-open');
}

/**
 * 打开图片灯箱（全屏磨砂遮罩 + 居中放大 + alt 图注）
 *
 * 关闭方式：点击遮罩空白处 / 点击右上角 × / 按 Esc（三者均会彻底移除节点与监听）。
 * 文本一律用 textContent 赋值，不拼接 HTML，杜绝图注带来的 XSS。
 * @param {string} src - 图片地址（已由渲染器做过安全校验）
 * @param {string} [alt] - 图注文本
 */
export function openImageLightbox(src, alt = '') {
    if (!src) return;
    // 已有实例先清理，保证同一时刻只存在一个灯箱
    closeImageLightbox();

    const caption = String(alt || '').trim();

    const overlay = document.createElement('div');
    overlay.className = 'docs-lightbox-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', caption || 'Image preview');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'docs-lightbox-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.textContent = '×';

    const figure = document.createElement('figure');
    figure.className = 'docs-lightbox-figure';

    const img = document.createElement('img');
    img.className = 'docs-lightbox-img';
    img.src = src;
    img.alt = caption;
    figure.appendChild(img);

    if (caption) {
        const cap = document.createElement('figcaption');
        cap.className = 'docs-lightbox-caption';
        cap.textContent = caption;
        figure.appendChild(cap);
    }

    overlay.appendChild(closeBtn);
    overlay.appendChild(figure);
    document.body.appendChild(overlay);
    lightboxEl = overlay;
    document.documentElement.classList.add('is-lightbox-open');

    // 点击遮罩空白区域关闭（点在图/图注上不关闭）
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeImageLightbox();
    });
    closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeImageLightbox();
    });

    lightboxKeyHandler = (e) => {
        if (e.key === 'Escape' || e.key === 'Esc') {
            e.preventDefault();
            closeImageLightbox();
        }
    };
    document.addEventListener('keydown', lightboxKeyHandler);

    // 焦点交给关闭按钮，键盘用户可直接 Esc 退出
    closeBtn.focus({ preventScroll: true });
}

/**
 * 复制文本到剪贴板（兼容无 Clipboard API 的环境）
 * @param {string} text
 */
async function copyText(text) {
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
    if (!ok) {
        throw new Error(t('docs.errClipboard'));
    }
}

/**
 * 加载文档清单 ./docs/manifest.json（禁用缓存以确保读取最新清单）
 * @param {boolean} [force=false]
 */
async function fetchManifest(force = false) {
    if (manifestData && !force) {
        return manifestData;
    }
    const resp = await fetch(MANIFEST_URL, { cache: 'no-store' });
    if (!resp.ok) {
        throw new Error(t('docs.errManifestHttp', { status: resp.status }));
    }
    const data = await resp.json();
    if (!data || !Array.isArray(data.docs) || data.docs.length === 0) {
        throw new Error(t('docs.errManifestInvalid'));
    }
    manifestData = {
        repoUrl: String(data.repoUrl || DEFAULT_REPO_URL).replace(/\/+$/, ''),
        branch: String(data.branch || DEFAULT_BRANCH),
        docs: data.docs,
    };
    return manifestData;
}

/**
 * 拼接 GitHub 原文链接
 * @param {object} manifest
 * @param {string} filePath
 * @returns {string}
 */
function buildGithubBlobUrl(manifest, filePath) {
    const repoUrl = (manifest && manifest.repoUrl) || DEFAULT_REPO_URL;
    const branch = (manifest && manifest.branch) || DEFAULT_BRANCH;
    return `${repoUrl}/blob/${branch}/${filePath}`;
}

/**
 * 拉取、解析并缓存单篇 Markdown 文档（按 `${lang}:${file}` 隔离缓存）
 * @param {object} manifest
 * @param {{ id: string, title: string, file: string, summary: string }} doc
 * @param {boolean} [forceRefresh=false]
 * @param {string} [lang]
 * @returns {Promise<{ html: string, headings: Array, excerpt: string }>}
 */
async function fetchAndCacheDoc(manifest, doc, forceRefresh = false, lang = getLang()) {
    const cacheKey = `${lang}:${doc.file}`;
    if (!forceRefresh && docCache.has(cacheKey)) {
        return docCache.get(cacheKey);
    }

    const resp = await fetch(`./${doc.file}`, {
        cache: forceRefresh ? 'no-store' : 'default',
    });
    if (!resp.ok) {
        throw new Error(t('docs.errDocHttp', { file: doc.file, status: resp.status }));
    }
    const rawMarkdown = await resp.text();
    const { knownFiles } = collectDocRoutes(manifest);
    const repoBlobBase = `${manifest.repoUrl}/blob/${manifest.branch}`;
    const parsed = renderMarkdown(rawMarkdown, {
        currentFile: doc.file,
        knownFiles,
        repoBlobBase,
        copyLabel: t('common.copy'),
    });
    const entry = {
        html: parsed.html,
        headings: parsed.headings,
        excerpt: extractMarkdownExcerpt(rawMarkdown),
    };
    docCache.set(cacheKey, entry);
    return entry;
}

/**
 * 渲染文档&支持页面
 * @param {HTMLElement} container
 * @param {{ preserveState?: boolean }} [options]
 */
export function renderDocsPage(container, { preserveState = false } = {}) {
    container.innerHTML = '';
    if (!preserveState) {
        viewMode = 'index';
        activeCategory = 'all';
    }

    const page = document.createElement('div');
    page.className = 'content-area docs-page';

    const tabBarSlot = document.createElement('div');
    tabBarSlot.className = 'docs-tab-slot';

    const contentEl = document.createElement('div');
    contentEl.className = 'docs-content';

    const statusBar = document.createElement('div');
    statusBar.className = 'status-bar docs-status-bar';
    statusBar.innerHTML = `
        <div class="status-info">
            <span class="status-dot docs-dot-idle" id="docs-status-dot"></span>
            <span class="docs-status-text" id="docs-status-text">${escapeHtml(t('docs.statusInit'))}</span>
        </div>
        <div class="status-bar-right">
            <a class="btn-ghost docs-issue-link" id="docs-issue-link"
               href="${escapeHtml(DEFAULT_REPO_URL)}/issues"
               target="_blank" rel="noopener noreferrer">
                ${EXTERNAL_SVG}
                <span>${escapeHtml(t('docs.feedbackIssue'))}</span>
            </a>
        </div>
    `;

    page.appendChild(tabBarSlot);
    page.appendChild(contentEl);
    page.appendChild(statusBar);
    container.appendChild(page);

    let tabBarEl = null;
    let articleEl = null;
    let tocEl = null;
    let currentHeadings = [];

    const setStatus = (state, text) => {
        const dot = statusBar.querySelector('#docs-status-dot');
        const label = statusBar.querySelector('#docs-status-text');
        if (dot) {
            dot.className = 'status-dot';
            if (state === 'ready') dot.classList.add('connected');
            else if (state === 'idle') dot.classList.add('docs-dot-idle');
        }
        if (label) {
            label.textContent = text;
        }
    };

    const getCategoryLabel = (categoryId) => {
        const found = DOC_CATEGORIES.find((c) => c.id === categoryId);
        return found ? t(found.labelKey) : categoryId;
    };

    const updateBreadcrumb = (doc) => {
        const bc = tabBarSlot.querySelector('#docs-breadcrumb');
        if (!bc || !doc) return;
        const catId = doc.category || 'technical';
        bc.innerHTML = `
            <button type="button" class="docs-crumb-link" data-crumb-cat="all">${escapeHtml(t('docs.centerTitle'))}</button>
            <span class="docs-crumb-sep" aria-hidden="true">/</span>
            <button type="button" class="docs-crumb-link" data-crumb-cat="${escapeHtml(catId)}">${escapeHtml(getCategoryLabel(catId))}</button>
            <span class="docs-crumb-sep" aria-hidden="true">/</span>
            <span class="docs-crumb-current" title="${escapeHtml(doc.title)}">${escapeHtml(doc.title)}</span>
        `;
    };

    const updateGithubLink = (doc) => {
        const ghLink = tabBarSlot.querySelector('#btn-docs-github');
        if (ghLink && manifestData && doc) {
            ghLink.href = buildGithubBlobUrl(manifestData, doc.file);
        }
        updateBreadcrumb(doc);
    };

    const setRefreshBusy = (selector, busy) => {
        const btn = tabBarSlot.querySelector(selector);
        if (!btn) return;
        btn.disabled = busy;
        btn.classList.toggle('is-loading', busy);
    };

    const renderToc = (headings) => {
        if (!tocEl) return;
        const tocList = tocEl.querySelector('#docs-toc-list');
        if (!tocList) return;

        const filtered = (headings || []).filter((h) => h.level === 2 || h.level === 3);
        currentHeadings = filtered;

        if (!filtered.length) {
            tocList.innerHTML = `<span class="docs-toc-empty">${escapeHtml(t('docs.tocEmpty'))}</span>`;
            return;
        }

        tocList.innerHTML = filtered
            .map((h, idx) => {
                const activeClass = idx === 0 ? ' is-active' : '';
                return `<a href="#${escapeHtml(h.id)}" class="docs-toc-item level-${h.level}${activeClass}" data-toc-id="${escapeHtml(h.id)}">${escapeHtml(h.text)}</a>`;
            })
            .join('');
    };

    const highlightTocId = (id) => {
        if (!tocEl) return;
        const tocList = tocEl.querySelector('#docs-toc-list');
        if (!tocList) return;
        tocList.querySelectorAll('.docs-toc-item').forEach((item) => {
            item.classList.toggle('is-active', item.dataset.tocId === id);
        });
    };

    const scrollToHeadingId = (id) => {
        if (!id || !articleEl) return false;
        const target = articleEl.querySelector(`[id="${CSS.escape(id)}"]`);
        if (!target) return false;
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        highlightTocId(id);
        return true;
    };

    /** 滚动时同步高亮右侧当前章节（仅二级视图生效） */
    let scrollRaf = 0;
    contentEl.addEventListener('scroll', () => {
        if (viewMode !== 'detail' || scrollRaf || !currentHeadings.length || !articleEl) return;
        scrollRaf = requestAnimationFrame(() => {
            scrollRaf = 0;
            if (viewMode !== 'detail' || !articleEl) return;
            const containerTop = contentEl.getBoundingClientRect().top;
            let activeId = currentHeadings[0].id;
            for (const h of currentHeadings) {
                const el = articleEl.querySelector(`[id="${CSS.escape(h.id)}"]`);
                if (!el) continue;
                if (el.getBoundingClientRect().top - containerTop <= 36) {
                    activeId = h.id;
                } else {
                    break;
                }
            }
            highlightTocId(activeId);
        });
    }, { passive: true });

    /** 预拉取清单内全部当前语言文档以填充卡片摘录并预热缓存 */
    const prefetchAllDocs = async (manifest, forceRefresh = false) => {
        const myPrefetchSeq = ++prefetchSeq;
        const lang = getLang();
        const localizedDocs = manifest.docs.map((d) => resolveDocEntry(d, lang));
        setRefreshBusy('#btn-docs-index-refresh', true);

        await Promise.allSettled(
            localizedDocs.map(async (doc) => {
                try {
                    const entry = await fetchAndCacheDoc(manifest, doc, forceRefresh, lang);
                    if (myPrefetchSeq !== prefetchSeq || !container.contains(page) || viewMode !== 'index') {
                        return;
                    }
                    const excerptEl = contentEl.querySelector(`[data-doc-excerpt="${CSS.escape(doc.file)}"]`);
                    if (excerptEl) {
                        excerptEl.classList.remove('is-loading');
                        excerptEl.textContent = entry.excerpt || t('docs.excerptEmpty');
                    }
                } catch {
                    if (myPrefetchSeq !== prefetchSeq || !container.contains(page) || viewMode !== 'index') {
                        return;
                    }
                    const excerptEl = contentEl.querySelector(`[data-doc-excerpt="${CSS.escape(doc.file)}"]`);
                    if (excerptEl) {
                        excerptEl.classList.remove('is-loading');
                        excerptEl.textContent = t('docs.excerptFailed');
                    }
                }
            })
        );

        if (myPrefetchSeq === prefetchSeq && container.contains(page)) {
            setRefreshBusy('#btn-docs-index-refresh', false);
        }
    };

    /** 渲染一级主视图：索引卡片网格 */
    const renderIndexView = (manifest, { forcePrefetch = false } = {}) => {
        viewMode = 'index';
        loadSeq += 1;
        articleEl = null;
        tocEl = null;
        tabBarEl = null;
        currentHeadings = [];
        contentEl.scrollTop = 0;

        const lang = getLang();
        const localizedDocs = manifest.docs.map((d) => resolveDocEntry(d, lang));
        const filteredDocs = activeCategory === 'all'
            ? localizedDocs
            : localizedDocs.filter((d) => d.category === activeCategory);

        const catTabsHtml = DOC_CATEGORIES.map((cat) => {
            const isActive = cat.id === activeCategory;
            return `<button type="button" class="docs-cat-tab${isActive ? ' is-active' : ''}" data-doc-cat="${escapeHtml(cat.id)}" aria-pressed="${isActive ? 'true' : 'false'}">${escapeHtml(t(cat.labelKey))}</button>`;
        }).join('');

        const bar = document.createElement('div');
        bar.className = 'tab-bar docs-index-bar';
        bar.innerHTML = `
            <div class="docs-index-header">
                <span class="docs-index-title">${escapeHtml(t('docs.centerTitle'))}</span>
                <span class="docs-count-pill">${escapeHtml(t('docs.countPill', { count: filteredDocs.length }))}</span>
            </div>
            <div class="docs-cat-tabs" role="tablist" aria-label="${escapeHtml(t('docs.centerTitle'))}">
                ${catTabsHtml}
            </div>
            <div class="tab-spacer"></div>
            <div class="tab-right">
                <button type="button" class="btn-ghost docs-action-btn" id="btn-docs-index-refresh" title="${escapeHtml(t('docs.refreshListTitle'))}">
                    ${REFRESH_SVG}
                    <span>${escapeHtml(t('docs.refreshList'))}</span>
                </button>
                <a class="btn-ghost docs-action-btn" id="btn-docs-repo"
                   href="${escapeHtml(manifest.repoUrl)}"
                   target="_blank" rel="noopener noreferrer">
                    ${EXTERNAL_SVG}
                    <span>${escapeHtml(t('docs.githubRepo'))}</span>
                </a>
            </div>
        `;
        tabBarSlot.innerHTML = '';
        tabBarSlot.appendChild(bar);

        bar.querySelectorAll('[data-doc-cat]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const nextCat = btn.dataset.docCat || 'all';
                if (nextCat === activeCategory) return;
                activeCategory = nextCat;
                renderIndexView(manifest);
            });
        });

        const refreshListBtn = bar.querySelector('#btn-docs-index-refresh');
        if (refreshListBtn) {
            refreshListBtn.addEventListener('click', () => {
                docCache.clear();
                initDocs(true, { forcePrefetch: true });
            });
        }

        const grid = document.createElement('div');
        grid.className = 'docs-card-grid';
        grid.innerHTML = filteredDocs.length
            ? filteredDocs.map((doc) => {
                const cached = docCache.get(`${lang}:${doc.file}`);
                const excerptText = cached
                    ? (cached.excerpt || t('docs.excerptEmpty'))
                    : t('docs.excerptLoading');
                const loadingCls = cached ? '' : ' is-loading';
                return `
                    <button type="button" class="docs-card" data-doc-id="${escapeHtml(doc.id)}">
                        <div class="docs-card-head">
                            <span class="docs-card-title">${escapeHtml(doc.title)}</span>
                            <code class="docs-card-file">${escapeHtml(doc.file)}</code>
                        </div>
                        <div class="docs-card-summary">${escapeHtml(doc.summary)}</div>
                        <p class="docs-card-excerpt${loadingCls}" data-doc-excerpt="${escapeHtml(doc.file)}">${escapeHtml(excerptText)}</p>
                        <div class="docs-card-footer">
                            <span class="docs-card-cta">${escapeHtml(t('docs.readMore'))}</span>
                        </div>
                    </button>
                `;
            }).join('')
            : `<div class="docs-cat-empty">${escapeHtml(t('docs.catEmpty'))}</div>`;

        contentEl.innerHTML = '';
        contentEl.appendChild(grid);

        setStatus('ready', t('docs.statusIndexSummary', { count: filteredDocs.length }));

        const hasUncached = localizedDocs.some((d) => !docCache.has(`${lang}:${d.file}`));
        if (forcePrefetch || hasUncached) {
            prefetchAllDocs(manifest, forcePrefetch);
        }
    };

    /** 加载并渲染二级视图中的指定文档 */
    const loadDoc = async (docId, opts = {}) => {
        if (!manifestData || !articleEl) return;
        const lang = getLang();
        const rawDoc = manifestData.docs.find((d) => d.id === docId) || manifestData.docs[0];
        if (!rawDoc) return;
        const doc = resolveDocEntry(rawDoc, lang);

        activeDocId = doc.id;
        updateGithubLink(doc);

        const cacheKey = `${lang}:${doc.file}`;
        if (opts.forceRefresh) {
            docCache.delete(cacheKey);
        }

        const seq = ++loadSeq;
        const cached = docCache.get(cacheKey);

        if (cached) {
            articleEl.innerHTML = `<div class="md-body">${cached.html}</div>`;
            renderToc(cached.headings);
            setStatus('ready', `${doc.file} · ${doc.summary || doc.title}`);
            if (opts.hash) {
                scrollToHeadingId(opts.hash);
            } else {
                contentEl.scrollTop = 0;
            }
            return;
        }

        articleEl.innerHTML = buildLoadingHtml(t('docs.loadingFile', { file: doc.file }));
        renderToc([]);
        setStatus('idle', t('docs.statusLoadingFile', { file: doc.file }));
        setRefreshBusy('#btn-docs-refresh', true);

        try {
            const entry = await fetchAndCacheDoc(manifestData, doc, Boolean(opts.forceRefresh), lang);
            if (seq !== loadSeq || !container.contains(page) || viewMode !== 'detail') return;

            articleEl.innerHTML = `<div class="md-body">${entry.html}</div>`;
            renderToc(entry.headings);
            setStatus('ready', `${doc.file} · ${doc.summary || doc.title}`);

            if (opts.hash) {
                scrollToHeadingId(opts.hash);
            } else {
                contentEl.scrollTop = 0;
            }
        } catch (err) {
            if (seq !== loadSeq || !container.contains(page) || viewMode !== 'detail') return;
            const msg = err && err.message ? err.message : String(err);
            articleEl.innerHTML = buildErrorHtml(t('docs.errorLoadTitle'), msg, t('common.retry'));
            renderToc([]);
            setStatus('error', t('docs.statusLoadFailed', { file: doc.file }));
        } finally {
            if (seq === loadSeq) {
                setRefreshBusy('#btn-docs-refresh', false);
            }
        }
    };

    /** 渲染二级详情视图：返回列表 + 文件夹面包屑路径 + 双栏正文与粘性 TOC */
    const renderDetailView = async (manifest, docId) => {
        viewMode = 'detail';
        const lang = getLang();
        const localizedDocs = manifest.docs.map((d) => resolveDocEntry(d, lang));
        const targetDoc = localizedDocs.find((d) => d.id === docId) || localizedDocs[0];
        activeDocId = targetDoc.id;

        const bar = document.createElement('div');
        bar.className = 'tab-bar docs-detail-bar';
        bar.innerHTML = `
            <button type="button" class="btn-ghost docs-back-btn" id="btn-docs-back">${escapeHtml(t('docs.backToList'))}</button>
            <span class="docs-tab-divider" aria-hidden="true"></span>
            <nav class="docs-breadcrumb" id="docs-breadcrumb" aria-label="${escapeHtml(t('docs.centerTitle'))}"></nav>
            <div class="tab-spacer"></div>
            <div class="tab-right">
                <button type="button" class="btn-ghost docs-action-btn" id="btn-docs-refresh" title="${escapeHtml(t('docs.refreshDocTitle'))}">
                    ${REFRESH_SVG}
                    <span>${escapeHtml(t('docs.refreshDoc'))}</span>
                </button>
                <a class="btn-ghost docs-action-btn" id="btn-docs-github"
                   href="${escapeHtml(buildGithubBlobUrl(manifest, targetDoc.file))}"
                   target="_blank" rel="noopener noreferrer">
                    ${EXTERNAL_SVG}
                    <span>${escapeHtml(t('docs.githubRaw'))}</span>
                </a>
            </div>
        `;
        tabBarEl = bar;

        const backBtn = bar.querySelector('#btn-docs-back');
        if (backBtn) {
            backBtn.addEventListener('click', () => {
                if (manifestData) {
                    renderIndexView(manifestData);
                }
            });
        }

        const bcEl = bar.querySelector('#docs-breadcrumb');
        if (bcEl) {
            bcEl.addEventListener('click', (e) => {
                const crumbBtn = e.target.closest('[data-crumb-cat]');
                if (!crumbBtn || !manifestData) return;
                activeCategory = crumbBtn.dataset.crumbCat || 'all';
                renderIndexView(manifestData);
            });
        }

        tabBarSlot.innerHTML = '';
        tabBarSlot.appendChild(bar);
        updateBreadcrumb(targetDoc);

        const refreshBtn = tabBarSlot.querySelector('#btn-docs-refresh');
        if (refreshBtn) {
            refreshBtn.addEventListener('click', () => {
                loadDoc(activeDocId, { forceRefresh: true });
            });
        }

        const layoutEl = document.createElement('div');
        layoutEl.className = 'docs-layout';

        articleEl = document.createElement('article');
        articleEl.className = 'docs-article section-card';

        tocEl = document.createElement('aside');
        tocEl.className = 'docs-toc';
        tocEl.setAttribute('aria-label', t('docs.tocLabel'));
        tocEl.innerHTML = `
            <div class="docs-toc-card">
                <div class="docs-toc-title">${escapeHtml(t('docs.tocTitle'))}</div>
                <nav class="docs-toc-list" id="docs-toc-list">
                    <span class="docs-toc-empty">${escapeHtml(t('docs.tocLoading'))}</span>
                </nav>
            </div>
        `;

        tocEl.addEventListener('click', (e) => {
            const link = e.target.closest('a[data-toc-id]');
            if (!link) return;
            e.preventDefault();
            scrollToHeadingId(link.dataset.tocId);
        });

        layoutEl.appendChild(articleEl);
        layoutEl.appendChild(tocEl);
        contentEl.innerHTML = '';
        contentEl.appendChild(layoutEl);
        contentEl.scrollTop = 0;

        await loadDoc(activeDocId);
    };

    /** 内容区统一事件委托：卡片点击、图片放大、错误重试、代码块复制、站内 .md 跳转、页内锚点 */
    contentEl.addEventListener('click', async (e) => {
        // 正文图片：点击放大（被 <a> 包裹时交给链接自身处理）
        const mdImg = e.target.closest('.md-body img');
        if (mdImg && !mdImg.closest('a')) {
            e.preventDefault();
            openImageLightbox(mdImg.currentSrc || mdImg.src, mdImg.alt || mdImg.title || '');
            return;
        }

        const cardBtn = e.target.closest('.docs-card[data-doc-id]');
        if (cardBtn && manifestData) {
            renderDetailView(manifestData, cardBtn.dataset.docId);
            return;
        }

        const retryBtn = e.target.closest('[data-docs-retry]');
        if (retryBtn) {
            if (!manifestData || viewMode === 'index') {
                initDocs(true, { forcePrefetch: true });
            } else {
                loadDoc(activeDocId || manifestData.docs[0].id, { forceRefresh: true });
            }
            return;
        }

        const copyBtn = e.target.closest('[data-code-copy]');
        if (copyBtn) {
            const block = copyBtn.closest('.md-code-block');
            const codeEl = block ? block.querySelector('pre code') : null;
            if (!codeEl) return;
            try {
                await copyText(codeEl.textContent || '');
                copyBtn.textContent = t('common.copied');
                copyBtn.classList.add('is-copied');
                setTimeout(() => {
                    copyBtn.textContent = t('common.copy');
                    copyBtn.classList.remove('is-copied');
                }, 1500);
            } catch {
                copyBtn.textContent = t('common.copyFailed');
                setTimeout(() => {
                    copyBtn.textContent = t('common.copy');
                }, 1500);
            }
            return;
        }

        const docLink = e.target.closest('a[data-doc-file]');
        if (docLink && manifestData) {
            e.preventDefault();
            const targetFile = docLink.dataset.docFile;
            const targetHash = docLink.dataset.docHash || '';
            const { fileToDocId } = collectDocRoutes(manifestData);
            const targetDocId = fileToDocId.get(targetFile);
            if (targetDocId) {
                loadDoc(targetDocId, { hash: targetHash });
            }
            return;
        }

        const anchorLink = e.target.closest('a[href^="#"]');
        if (anchorLink) {
            const href = anchorLink.getAttribute('href') || '';
            if (href.length > 1 && !href.startsWith('#doc=')) {
                let targetId = href.slice(1);
                try {
                    targetId = decodeURIComponent(targetId);
                } catch {
                    // 保留原始片段作为兜底
                }
                if (scrollToHeadingId(targetId)) {
                    e.preventDefault();
                }
            }
        }
    });

    /** 初始化清单并根据 preserveState 渲染一级索引或保留二级阅读视图 */
    const initDocs = async (forceManifest = false, { forcePrefetch = false } = {}) => {
        tabBarSlot.innerHTML = '';
        contentEl.innerHTML = `<div class="section-card">${buildLoadingHtml(t('docs.loadingManifest'))}</div>`;
        setStatus('idle', t('docs.statusReadingManifest'));

        try {
            const manifest = await fetchManifest(forceManifest);
            if (!container.contains(page)) return;

            const issueLink = statusBar.querySelector('#docs-issue-link');
            if (issueLink) {
                issueLink.href = `${manifest.repoUrl}/issues`;
            }

            if (preserveState && viewMode === 'detail' && activeDocId) {
                await renderDetailView(manifest, activeDocId);
            } else {
                renderIndexView(manifest, { forcePrefetch });
            }
        } catch (err) {
            if (!container.contains(page)) return;
            const msg = err && err.message ? err.message : String(err);
            contentEl.innerHTML = `<div class="section-card">${buildErrorHtml(t('docs.errorManifestTitle'), msg, t('common.reload'))}</div>`;
            setStatus('error', t('docs.statusManifestFailed'));
        }
    };

    initDocs(false);
}

/**
 * 构建加载态 HTML
 * @param {string} message
 * @returns {string}
 */
function buildLoadingHtml(message) {
    return `
        <div class="docs-state docs-state-loading">
            <span class="docs-spinner" aria-hidden="true"></span>
            <p>${escapeHtml(message)}</p>
        </div>
    `;
}

/**
 * 构建错误态 HTML（含重试按钮）
 * @param {string} title
 * @param {string} detail
 * @param {string} btnText
 * @returns {string}
 */
function buildErrorHtml(title, detail, btnText) {
    return `
        <div class="docs-state docs-state-error">
            <h4>${escapeHtml(title)}</h4>
            <p>${escapeHtml(detail)}</p>
            <button type="button" class="btn-primary" data-docs-retry>${escapeHtml(btnText)}</button>
        </div>
    `;
}

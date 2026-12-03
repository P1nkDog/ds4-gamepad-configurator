/**
 * docs.js - 文档&支持页面（卡片索引主视图 + 二级正文阅读器）
 *
 * 从同源 ./docs/manifest.json 动态读取文档清单，按需拉取并预热仓库内 Markdown 原文，
 * 使用零依赖安全 GFM 引擎（js/utils/markdown.js）提供两级阅读体验：
 * 1. 一级主视图：索引卡片网格（标题 + 文件名 + 简介 + 正文开头摘录）
 * 2. 二级详情视图：双栏 Markdown 正文 + 右侧粘性 TOC 目录 + 顶栏「返回列表」
 */

import { renderTabBar, setActiveTab } from '../components/tabs.js';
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

/** 文档渲染与摘录内存缓存：file -> { html, headings, excerpt } */
const docCache = new Map();

let manifestData = null;
let viewMode = 'index';
let activeDocId = null;
let loadSeq = 0;
let prefetchSeq = 0;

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
        throw new Error('当前浏览器不支持自动复制');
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
        throw new Error(`清单加载失败（HTTP ${resp.status}）`);
    }
    const data = await resp.json();
    if (!data || !Array.isArray(data.docs) || data.docs.length === 0) {
        throw new Error('文档清单格式无效或为空');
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
 * 拉取、解析并缓存单篇 Markdown 文档（同时生成正文与开头摘录）
 * @param {object} manifest
 * @param {object} doc
 * @param {boolean} [forceRefresh=false]
 * @returns {Promise<{ html: string, headings: Array, excerpt: string }>}
 */
async function fetchAndCacheDoc(manifest, doc, forceRefresh = false) {
    if (!forceRefresh && docCache.has(doc.file)) {
        return docCache.get(doc.file);
    }

    const resp = await fetch(`./${doc.file}`, {
        cache: forceRefresh ? 'no-store' : 'default',
    });
    if (!resp.ok) {
        throw new Error(`无法读取 ${doc.file}（HTTP ${resp.status}）`);
    }
    const rawMarkdown = await resp.text();
    const knownFiles = new Set(manifest.docs.map((d) => d.file));
    const repoBlobBase = `${manifest.repoUrl}/blob/${manifest.branch}`;
    const parsed = renderMarkdown(rawMarkdown, {
        currentFile: doc.file,
        knownFiles,
        repoBlobBase,
    });
    const entry = {
        html: parsed.html,
        headings: parsed.headings,
        excerpt: extractMarkdownExcerpt(rawMarkdown),
    };
    docCache.set(doc.file, entry);
    return entry;
}

/**
 * 渲染文档&支持页面
 * @param {HTMLElement} container
 */
export function renderDocsPage(container) {
    container.innerHTML = '';
    viewMode = 'index';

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
            <span class="docs-status-text" id="docs-status-text">正在初始化文档...</span>
        </div>
        <div class="status-bar-right">
            <a class="btn-ghost docs-issue-link" id="docs-issue-link"
               href="${escapeHtml(DEFAULT_REPO_URL)}/issues"
               target="_blank" rel="noopener noreferrer">
                ${EXTERNAL_SVG}
                <span>反馈 Issue</span>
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

    const updateGithubLink = (doc) => {
        const ghLink = tabBarSlot.querySelector('#btn-docs-github');
        if (ghLink && manifestData && doc) {
            ghLink.href = buildGithubBlobUrl(manifestData, doc.file);
        }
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
            tocList.innerHTML = '<span class="docs-toc-empty">当前文档无二级目录</span>';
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

    /** 预拉取清单内全部文档以填充卡片摘录并预热缓存 */
    const prefetchAllDocs = async (manifest, forceRefresh = false) => {
        const myPrefetchSeq = ++prefetchSeq;
        setRefreshBusy('#btn-docs-index-refresh', true);

        await Promise.allSettled(
            manifest.docs.map(async (doc) => {
                try {
                    const entry = await fetchAndCacheDoc(manifest, doc, forceRefresh);
                    if (myPrefetchSeq !== prefetchSeq || !container.contains(page) || viewMode !== 'index') {
                        return;
                    }
                    const excerptEl = contentEl.querySelector(`[data-doc-excerpt="${CSS.escape(doc.file)}"]`);
                    if (excerptEl) {
                        excerptEl.classList.remove('is-loading');
                        excerptEl.textContent = entry.excerpt || '暂无正文摘录';
                    }
                } catch {
                    if (myPrefetchSeq !== prefetchSeq || !container.contains(page) || viewMode !== 'index') {
                        return;
                    }
                    const excerptEl = contentEl.querySelector(`[data-doc-excerpt="${CSS.escape(doc.file)}"]`);
                    if (excerptEl) {
                        excerptEl.classList.remove('is-loading');
                        excerptEl.textContent = '摘录预加载失败，点击卡片查看正文';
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
        loadSeq += 1; // 取消未完成的二级正文请求
        articleEl = null;
        tocEl = null;
        tabBarEl = null;
        currentHeadings = [];
        contentEl.scrollTop = 0;

        // 顶栏（左侧标题+计数，右侧刷新列表+GitHub仓库）
        const bar = document.createElement('div');
        bar.className = 'tab-bar docs-index-bar';
        bar.innerHTML = `
            <div class="docs-index-header">
                <span class="docs-index-title">文档中心</span>
                <span class="docs-count-pill">共 ${manifest.docs.length} 篇</span>
            </div>
            <div class="tab-spacer"></div>
            <div class="tab-right">
                <button type="button" class="btn-ghost docs-action-btn" id="btn-docs-index-refresh" title="重新读取文档清单并刷新摘录">
                    ${REFRESH_SVG}
                    <span>刷新列表</span>
                </button>
                <a class="btn-ghost docs-action-btn" id="btn-docs-repo"
                   href="${escapeHtml(manifest.repoUrl)}"
                   target="_blank" rel="noopener noreferrer">
                    ${EXTERNAL_SVG}
                    <span>GitHub 仓库</span>
                </a>
            </div>
        `;
        tabBarSlot.innerHTML = '';
        tabBarSlot.appendChild(bar);

        const refreshListBtn = bar.querySelector('#btn-docs-index-refresh');
        if (refreshListBtn) {
            refreshListBtn.addEventListener('click', () => {
                docCache.clear();
                initDocs(true, { forcePrefetch: true });
            });
        }

        // 内容区：响应式卡片网格
        const grid = document.createElement('div');
        grid.className = 'docs-card-grid';
        grid.innerHTML = manifest.docs.map((doc) => {
            const cached = docCache.get(doc.file);
            const excerptText = cached
                ? (cached.excerpt || '暂无正文摘录')
                : '正在加载正文摘录…';
            const loadingCls = cached ? '' : ' is-loading';
            return `
                <button type="button" class="docs-card" data-doc-id="${escapeHtml(doc.id)}">
                    <div class="docs-card-head">
                        <span class="docs-card-title">${escapeHtml(doc.title)}</span>
                        <code class="docs-card-file">${escapeHtml(doc.file)}</code>
                    </div>
                    <div class="docs-card-summary">${escapeHtml(doc.summary || '')}</div>
                    <p class="docs-card-excerpt${loadingCls}" data-doc-excerpt="${escapeHtml(doc.file)}">${escapeHtml(excerptText)}</p>
                    <div class="docs-card-footer">
                        <span class="docs-card-cta">阅读全文 →</span>
                    </div>
                </button>
            `;
        }).join('');

        contentEl.innerHTML = '';
        contentEl.appendChild(grid);

        setStatus('ready', `共 ${manifest.docs.length} 篇文档 · 点击卡片阅读正文`);

        // 预拉取未缓存的文档（或强制刷新时全量重拉）
        const hasUncached = manifest.docs.some((d) => !docCache.has(d.file));
        if (forcePrefetch || hasUncached) {
            prefetchAllDocs(manifest, forcePrefetch);
        }
    };

    /** 加载并渲染二级视图中的指定文档 */
    const loadDoc = async (docId, opts = {}) => {
        if (!manifestData || !articleEl) return;
        const doc = manifestData.docs.find((d) => d.id === docId) || manifestData.docs[0];
        if (!doc) return;

        activeDocId = doc.id;
        if (tabBarEl) setActiveTab(tabBarEl, doc.id);
        updateGithubLink(doc);

        if (opts.forceRefresh) {
            docCache.delete(doc.file);
        }

        const seq = ++loadSeq;
        const cached = docCache.get(doc.file);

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

        articleEl.innerHTML = buildLoadingHtml(`正在读取 ${doc.file} ...`);
        renderToc([]);
        setStatus('idle', `正在加载 ${doc.file} ...`);
        setRefreshBusy('#btn-docs-refresh', true);

        try {
            const entry = await fetchAndCacheDoc(manifestData, doc, Boolean(opts.forceRefresh));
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
            articleEl.innerHTML = buildErrorHtml('文档加载失败', msg, '重试加载');
            renderToc([]);
            setStatus('error', `${doc.file} · 加载失败`);
        } finally {
            if (seq === loadSeq) {
                setRefreshBusy('#btn-docs-refresh', false);
            }
        }
    };

    /** 渲染二级详情视图：返回列表 + 页签 + 双栏正文与粘性 TOC */
    const renderDetailView = async (manifest, docId) => {
        viewMode = 'detail';
        const targetDoc = manifest.docs.find((d) => d.id === docId) || manifest.docs[0];
        activeDocId = targetDoc.id;

        const tabs = manifest.docs.map((d) => ({ key: d.id, label: d.title }));
        const rightHtml = `
            <button type="button" class="btn-ghost docs-action-btn" id="btn-docs-refresh" title="清除当前文档缓存并重新加载">
                ${REFRESH_SVG}
                <span>刷新文档</span>
            </button>
            <a class="btn-ghost docs-action-btn" id="btn-docs-github"
               href="${escapeHtml(buildGithubBlobUrl(manifest, targetDoc.file))}"
               target="_blank" rel="noopener noreferrer">
                ${EXTERNAL_SVG}
                <span>GitHub 原文</span>
            </a>
        `;

        tabBarEl = renderTabBar(tabs, activeDocId, (key) => {
            loadDoc(key);
        }, rightHtml);

        const backBtn = document.createElement('button');
        backBtn.type = 'button';
        backBtn.className = 'btn-ghost docs-back-btn';
        backBtn.id = 'btn-docs-back';
        backBtn.textContent = '← 返回列表';
        backBtn.addEventListener('click', () => {
            if (manifestData) {
                renderIndexView(manifestData);
            }
        });

        const divider = document.createElement('span');
        divider.className = 'docs-tab-divider';
        divider.setAttribute('aria-hidden', 'true');

        tabBarEl.prepend(divider);
        tabBarEl.prepend(backBtn);

        tabBarSlot.innerHTML = '';
        tabBarSlot.appendChild(tabBarEl);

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
        tocEl.setAttribute('aria-label', '文档目录');
        tocEl.innerHTML = `
            <div class="docs-toc-card">
                <div class="docs-toc-title">本页目录</div>
                <nav class="docs-toc-list" id="docs-toc-list">
                    <span class="docs-toc-empty">加载中...</span>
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

    /** 内容区统一事件委托：卡片点击、错误重试、代码块复制、站内 .md 跳转、页内锚点 */
    contentEl.addEventListener('click', async (e) => {
        // 0. 一级卡片点击进入二级正文
        const cardBtn = e.target.closest('.docs-card[data-doc-id]');
        if (cardBtn && manifestData) {
            renderDetailView(manifestData, cardBtn.dataset.docId);
            return;
        }

        // 1. 重试按钮
        const retryBtn = e.target.closest('[data-docs-retry]');
        if (retryBtn) {
            if (!manifestData || viewMode === 'index') {
                initDocs(true, { forcePrefetch: true });
            } else {
                loadDoc(activeDocId || manifestData.docs[0].id, { forceRefresh: true });
            }
            return;
        }

        // 2. 代码块复制按钮
        const copyBtn = e.target.closest('[data-code-copy]');
        if (copyBtn) {
            const block = copyBtn.closest('.md-code-block');
            const codeEl = block ? block.querySelector('pre code') : null;
            if (!codeEl) return;
            try {
                await copyText(codeEl.textContent || '');
                copyBtn.textContent = '已复制';
                copyBtn.classList.add('is-copied');
                setTimeout(() => {
                    copyBtn.textContent = '复制';
                    copyBtn.classList.remove('is-copied');
                }, 1500);
            } catch {
                copyBtn.textContent = '复制失败';
                setTimeout(() => {
                    copyBtn.textContent = '复制';
                }, 1500);
            }
            return;
        }

        // 3. 站内 .md 文档链接无刷新切页签
        const docLink = e.target.closest('a[data-doc-file]');
        if (docLink && manifestData) {
            e.preventDefault();
            const targetFile = docLink.dataset.docFile;
            const targetHash = docLink.dataset.docHash || '';
            const targetDoc = manifestData.docs.find((d) => d.file === targetFile);
            if (targetDoc) {
                loadDoc(targetDoc.id, { hash: targetHash });
            }
            return;
        }

        // 4. 页内 #anchor 锚点平滑滚动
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

    /** 初始化清单并渲染一级卡片主视图 */
    const initDocs = async (forceManifest = false, { forcePrefetch = false } = {}) => {
        tabBarSlot.innerHTML = '';
        contentEl.innerHTML = `<div class="section-card">${buildLoadingHtml('正在加载文档清单...')}</div>`;
        setStatus('idle', '正在读取 docs/manifest.json ...');

        try {
            const manifest = await fetchManifest(forceManifest);
            if (!container.contains(page)) return;

            const issueLink = statusBar.querySelector('#docs-issue-link');
            if (issueLink) {
                issueLink.href = `${manifest.repoUrl}/issues`;
            }

            renderIndexView(manifest, { forcePrefetch });
        } catch (err) {
            if (!container.contains(page)) return;
            const msg = err && err.message ? err.message : String(err);
            contentEl.innerHTML = `<div class="section-card">${buildErrorHtml('文档清单加载失败', msg, '重新加载')}</div>`;
            setStatus('error', '文档清单加载失败');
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

/**
 * docs.js - 文档&支持页面
 *
 * 从同源 ./docs/manifest.json 动态读取文档清单，按需拉取仓库内 Markdown 原文，
 * 使用零依赖安全 GFM 引擎（js/utils/markdown.js）渲染双栏正文与右侧粘性 TOC 目录。
 */

import { renderTabBar, setActiveTab } from '../components/tabs.js';
import { renderMarkdown } from '../utils/markdown.js';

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

/** 文档渲染结果内存缓存：file -> { html, headings } */
const docCache = new Map();

let manifestData = null;
let activeDocId = null;
let loadSeq = 0;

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
 * 渲染文档&支持页面
 * @param {HTMLElement} container
 */
export function renderDocsPage(container) {
    container.innerHTML = '';

    const page = document.createElement('div');
    page.className = 'content-area docs-page';

    const tabBarSlot = document.createElement('div');
    tabBarSlot.className = 'docs-tab-slot';

    const contentEl = document.createElement('div');
    contentEl.className = 'docs-content';

    const layoutEl = document.createElement('div');
    layoutEl.className = 'docs-layout';

    const articleEl = document.createElement('article');
    articleEl.className = 'docs-article section-card';
    articleEl.innerHTML = buildLoadingHtml('正在加载文档清单...');

    const tocEl = document.createElement('aside');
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

    layoutEl.appendChild(articleEl);
    layoutEl.appendChild(tocEl);
    contentEl.appendChild(layoutEl);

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
    let currentHeadings = [];

    const setStatus = (state, text) => {
        const dot = statusBar.querySelector('#docs-status-dot');
        const label = statusBar.querySelector('#docs-status-text');
        if (dot) {
            dot.className = 'status-dot';
            if (state === 'ready') dot.classList.add('connected');
            else if (state === 'idle') dot.classList.add('docs-dot-idle');
            // state === 'error' 使用默认红色 status-dot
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

    const setRefreshBusy = (busy) => {
        const btn = tabBarSlot.querySelector('#btn-docs-refresh');
        if (!btn) return;
        btn.disabled = busy;
        btn.classList.toggle('is-loading', busy);
    };

    const renderToc = (headings) => {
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
        const tocList = tocEl.querySelector('#docs-toc-list');
        if (!tocList) return;
        tocList.querySelectorAll('.docs-toc-item').forEach((item) => {
            item.classList.toggle('is-active', item.dataset.tocId === id);
        });
    };

    const scrollToHeadingId = (id) => {
        if (!id) return false;
        const target = articleEl.querySelector(`[id="${CSS.escape(id)}"]`);
        if (!target) return false;
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        highlightTocId(id);
        return true;
    };

    /** 滚动时同步高亮右侧当前章节 */
    let scrollRaf = 0;
    contentEl.addEventListener('scroll', () => {
        if (scrollRaf || !currentHeadings.length) return;
        scrollRaf = requestAnimationFrame(() => {
            scrollRaf = 0;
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

    /** 右侧 TOC 目录点击平滑滚动 */
    tocEl.addEventListener('click', (e) => {
        const link = e.target.closest('a[data-toc-id]');
        if (!link) return;
        e.preventDefault();
        scrollToHeadingId(link.dataset.tocId);
    });

    /**
     * 加载并渲染指定文档
     * @param {string} docId
     * @param {{ forceRefresh?: boolean, hash?: string }} [opts]
     */
    const loadDoc = async (docId, opts = {}) => {
        if (!manifestData) return;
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
        setRefreshBusy(true);

        try {
            const resp = await fetch(`./${doc.file}`, {
                cache: opts.forceRefresh ? 'no-store' : 'default',
            });
            if (!resp.ok) {
                throw new Error(`无法读取 ${doc.file}（HTTP ${resp.status}）`);
            }
            const rawMarkdown = await resp.text();
            if (seq !== loadSeq || !container.contains(page)) return;

            const knownFiles = new Set(manifestData.docs.map((d) => d.file));
            const repoBlobBase = `${manifestData.repoUrl}/blob/${manifestData.branch}`;
            const parsed = renderMarkdown(rawMarkdown, {
                currentFile: doc.file,
                knownFiles,
                repoBlobBase,
            });

            docCache.set(doc.file, parsed);
            articleEl.innerHTML = `<div class="md-body">${parsed.html}</div>`;
            renderToc(parsed.headings);
            setStatus('ready', `${doc.file} · ${doc.summary || doc.title}`);

            if (opts.hash) {
                scrollToHeadingId(opts.hash);
            } else {
                contentEl.scrollTop = 0;
            }
        } catch (err) {
            if (seq !== loadSeq || !container.contains(page)) return;
            const msg = err && err.message ? err.message : String(err);
            articleEl.innerHTML = buildErrorHtml('文档加载失败', msg, '重试加载');
            renderToc([]);
            setStatus('error', `${doc.file} · 加载失败`);
        } finally {
            if (seq === loadSeq) {
                setRefreshBusy(false);
            }
        }
    };

    /** 正文区域事件委托：站内 .md 跳转、代码块复制、页内锚点、错误重试 */
    articleEl.addEventListener('click', async (e) => {
        // 1. 重试按钮
        const retryBtn = e.target.closest('[data-docs-retry]');
        if (retryBtn) {
            if (!manifestData) {
                initDocs(true);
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
                const targetId = decodeURIComponent(href.slice(1));
                if (scrollToHeadingId(targetId)) {
                    e.preventDefault();
                }
            }
        }
    });

    /** 初始化清单并渲染顶栏 Tab */
    const initDocs = async (forceManifest = false) => {
        articleEl.innerHTML = buildLoadingHtml('正在加载文档清单...');
        setStatus('idle', '正在读取 docs/manifest.json ...');

        try {
            const manifest = await fetchManifest(forceManifest);
            if (!container.contains(page)) return;

            const issueLink = statusBar.querySelector('#docs-issue-link');
            if (issueLink) {
                issueLink.href = `${manifest.repoUrl}/issues`;
            }

            const defaultDoc = manifest.docs.find((d) => d.id === activeDocId) || manifest.docs[0];
            activeDocId = defaultDoc.id;

            const tabs = manifest.docs.map((d) => ({ key: d.id, label: d.title }));
            const rightHtml = `
                <button type="button" class="btn-ghost docs-action-btn" id="btn-docs-refresh" title="清除当前文档缓存并重新加载">
                    ${REFRESH_SVG}
                    <span>刷新文档</span>
                </button>
                <a class="btn-ghost docs-action-btn" id="btn-docs-github"
                   href="${escapeHtml(buildGithubBlobUrl(manifest, defaultDoc.file))}"
                   target="_blank" rel="noopener noreferrer">
                    ${EXTERNAL_SVG}
                    <span>GitHub 原文</span>
                </a>
            `;

            tabBarSlot.innerHTML = '';
            tabBarEl = renderTabBar(tabs, activeDocId, (key) => {
                loadDoc(key);
            }, rightHtml);
            tabBarSlot.appendChild(tabBarEl);

            const refreshBtn = tabBarSlot.querySelector('#btn-docs-refresh');
            if (refreshBtn) {
                refreshBtn.addEventListener('click', () => {
                    loadDoc(activeDocId, { forceRefresh: true });
                });
            }

            await loadDoc(activeDocId);
        } catch (err) {
            if (!container.contains(page)) return;
            const msg = err && err.message ? err.message : String(err);
            articleEl.innerHTML = buildErrorHtml('文档清单加载失败', msg, '重新加载');
            renderToc([]);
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

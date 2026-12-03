/**
 * markdown.js - 零依赖安全 GFM Markdown 渲染引擎
 *
 * 特性：
 * - 先转义全部原生 HTML 字符，仅白名单放行 <br> / <br/>，杜绝 XSS 注入
 * - 支持标题 H1~H6（自动生成唯一中英文安全锚点 ID 并收集 headings 目录）
 * - 支持围栏代码块（带语言标签与复制按钮）、GFM 管道表格（含列对齐与横向滚动容器）
 * - 支持引用块、有序/无序/任务列表（多级缩进嵌套与续行代码块）、水平分隔线、段落合并
 * - 支持行内代码、粗体、斜体、删除线、图片、自动链接与站内 .md 相对路径路由
 */

/**
 * HTML 实体转义
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * 清理 Markdown 行内格式，提取标题纯文本供 TOC 与 slug 生成使用
 * @param {string} raw
 * @returns {string}
 */
function stripInlineMarkdown(raw) {
    return String(raw)
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/<((?:https?:\/\/)[^>\s]+)>/gi, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/__([^_]+)__/g, '$1')
        .replace(/~~([^~]+)~~/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/<br\s*\/?>/gi, ' ')
        .trim();
}

/**
 * 判断单行是否为纯链接、徽章或语言切换行（如 "English | [中文](./README.zh-CN.md)"）
 * @param {string} line
 * @returns {boolean}
 */
function isPureLinkOrSwitchLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return true;
    // 语言切换行特征：含 "|" 且存在 Markdown 链接
    if (/\|/.test(trimmed) && /\[[^\]]+\]\([^)]+\)/.test(trimmed)) {
        return true;
    }
    // 剥离链接、图片与常见分隔符后若无实质文字，视为纯链接/徽章行
    const residual = trimmed
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[[^\]]+\]\([^)]*\)/g, '')
        .replace(/<https?:\/\/[^>\s]+>/gi, '')
        .replace(/[|·•\-_/\\\s]+/g, '');
    return residual.length === 0;
}

/**
 * 从 Markdown 原文中提取干净的正文开头摘录（1~3 句）
 * @param {string} markdownText
 * @param {number} [maxLength=130]
 * @returns {string}
 */
export function extractMarkdownExcerpt(markdownText, maxLength = 130) {
    if (typeof markdownText !== 'string' || !markdownText.trim()) {
        return '';
    }

    const cleaned = markdownText
        .replace(/\r\n?/g, '\n')
        .replace(/<!--[\s\S]*?-->/g, '');
    const lines = cleaned.split('\n');

    let inCodeFence = false;
    let fenceChar = '';
    const paraLines = [];

    for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i];
        const trimmed = rawLine.trim();

        const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
        if (fenceMatch) {
            if (!inCodeFence) {
                inCodeFence = true;
                fenceChar = fenceMatch[1][0];
            } else if (trimmed.startsWith(fenceChar.repeat(3))) {
                inCodeFence = false;
                fenceChar = '';
            }
            if (paraLines.length > 0) break;
            continue;
        }
        if (inCodeFence) continue;

        if (!trimmed) {
            if (paraLines.length > 0) break;
            continue;
        }

        // 跳过标题、水平分隔线、表格、列表及 HTML 块行
        if (
            /^#{1,6}\s+/.test(trimmed) ||
            /^(?:---+|\*\*\*+|___+)\s*$/.test(trimmed) ||
            /^\|/.test(trimmed) ||
            /^[-*+]\s+/.test(trimmed) ||
            /^\d+\.\s+/.test(trimmed) ||
            /^<(?!https?:\/\/)[a-zA-Z!/][^>]*>/.test(trimmed)
        ) {
            if (paraLines.length > 0) break;
            continue;
        }

        const isQuote = /^>\s?/.test(trimmed);
        const contentLine = isQuote ? trimmed.replace(/^>\s?/, '').trim() : trimmed;
        if (!contentLine || isPureLinkOrSwitchLine(contentLine)) {
            if (paraLines.length > 0) break;
            continue;
        }

        const plain = stripInlineMarkdown(contentLine);
        if (plain) {
            paraLines.push(plain);
            const joinedSoFar = paraLines.join(' ').replace(/\s+/g, ' ').trim();
            if (joinedSoFar.length >= maxLength) {
                break;
            }
        }
    }

    const fullText = paraLines.join(' ').replace(/\s+/g, ' ').trim();
    if (!fullText) return '';

    // 最多保留前 3 句
    const sentenceMatches = fullText.match(/[^。！？.!?]+[。！？.!?]?/g);
    let excerpt = sentenceMatches
        ? sentenceMatches.slice(0, 3).join('').trim()
        : fullText;

    if (excerpt.length > maxLength) {
        excerpt = `${excerpt.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
    }
    return excerpt;
}

/**
 * 生成安全且唯一的标题锚点 ID（支持中文与重复标题自动追加 -2 后缀）
 * @param {string} text
 * @param {Map<string, number>} usedIds
 * @returns {string}
 */
function createHeadingId(text, usedIds) {
    let base = text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, '')
        .trim()
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-');

    if (!base) {
        base = 'section';
    }

    const count = usedIds.get(base) || 0;
    usedIds.set(base, count + 1);
    return count === 0 ? base : `${base}-${count + 1}`;
}

/**
 * 基于当前文档路径解析相对链接，返回归一化后的仓库相对路径
 * 若链接为外链、纯锚点、非法协议或越出仓库根目录，则返回 null
 * @param {string} currentFile - 当前文档的仓库相对路径，如 "README.zh-CN.md" 或 "docs/technical.md"
 * @param {string} href - 链接目标
 * @returns {string|null}
 */
export function resolveDocPath(currentFile, href) {
    if (typeof href !== 'string') return null;
    const trimmed = href.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) {
        return null;
    }
    // 带协议前缀（http: / https: / mailto: / javascript: 等）不是相对路径
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
        return null;
    }

    const pathOnly = trimmed.split('#')[0].split('?')[0].replace(/\\/g, '/');
    if (!pathOnly) return null;

    const baseDirParts = String(currentFile || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .split('/');
    if (baseDirParts.length > 0) {
        baseDirParts.pop(); // 移除文件名，保留目录
    }

    const stack = pathOnly.startsWith('/') ? [] : baseDirParts.filter(Boolean);
    const segments = pathOnly.split('/');

    for (const seg of segments) {
        if (!seg || seg === '.') continue;
        if (seg === '..') {
            if (stack.length === 0) return null; // 越出仓库根目录
            stack.pop();
        } else {
            stack.push(seg);
        }
    }

    return stack.length > 0 ? stack.join('/') : null;
}

/**
 * 校验并路由链接目标
 * @param {string} rawHref
 * @param {object} options
 * @returns {{ safe: boolean, href?: string, external?: boolean, docFile?: string, docHash?: string }}
 */
function routeHref(rawHref, options) {
    const trimmed = String(rawHref || '').trim();
    if (!trimmed) return { safe: false };

    // 去除控制字符后检查协议，防止 javascript:\n 绕过
    const normalizedForScheme = trimmed.replace(/[\u0000-\u001F\u007F\s]+/g, '');
    const schemeMatch = normalizedForScheme.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);

    if (schemeMatch) {
        const scheme = schemeMatch[1].toLowerCase();
        if (scheme === 'http' || scheme === 'https') {
            return { safe: true, href: trimmed, external: true };
        }
        if (scheme === 'mailto') {
            return { safe: true, href: trimmed, external: false };
        }
        return { safe: false };
    }

    if (trimmed.startsWith('//')) {
        return { safe: false };
    }

    if (trimmed.startsWith('#')) {
        return { safe: true, href: trimmed, external: false };
    }

    // 相对路径：拆出 hash 片段
    const hashIdx = trimmed.indexOf('#');
    const pathPart = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const hashPart = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : '';
    const resolved = resolveDocPath(options.currentFile || '', pathPart);
    if (!resolved) {
        return { safe: false };
    }

    const knownSet = options.knownFiles instanceof Set
        ? options.knownFiles
        : new Set(Array.isArray(options.knownFiles) ? options.knownFiles : []);

    if (knownSet.has(resolved)) {
        return {
            safe: true,
            href: `#doc=${encodeURIComponent(resolved)}`,
            docFile: resolved,
            docHash: hashPart,
            external: false,
        };
    }

    if (options.repoBlobBase) {
        const base = String(options.repoBlobBase).replace(/\/+$/, '');
        const hashSuffix = hashPart ? `#${hashPart}` : '';
        return {
            safe: true,
            href: `${base}/${resolved}${hashSuffix}`,
            external: true,
        };
    }

    const hashSuffix = hashPart ? `#${hashPart}` : '';
    return {
        safe: true,
        href: `./${resolved}${hashSuffix}`,
        external: false,
    };
}

/**
 * 渲染行内 Markdown（先安全转义 HTML，再解析行内语法）
 * @param {string} rawText
 * @param {object} options
 * @returns {string}
 */
function renderInline(rawText, options) {
    const placeholders = [];
    const stash = (html) => {
        const token = `\u0000MDPH${placeholders.length}\u0000`;
        placeholders.push(html);
        return token;
    };

    // 1. 先提取行内代码（支持单反引号与双反引号），内容严格 HTML 转义且不再二次解析
    let text = String(rawText).replace(/(`+)([\s\S]*?)\1/g, (_m, _ticks, code) => {
        const trimmedCode = code.length >= 2 && code.startsWith(' ') && code.endsWith(' ')
            ? code.slice(1, -1)
            : code;
        return stash(`<code>${escapeHtml(trimmedCode)}</code>`);
    });

    // 2. 白名单提取安全的 <br> / <br/> 换行标签
    text = text.replace(/<br\s*\/?>/gi, () => stash('<br>'));

    // 3. 对剩余所有文本执行 HTML 转义，彻底拦截原生标签与事件属性注入
    text = escapeHtml(text);

    // 4. 自动链接 <https://...> / <http://...> / <mailto:...>
    text = text.replace(/&lt;((?:https?:\/\/|mailto:)[^&\s]+)&gt;/gi, (_m, url) => {
        const decodedUrl = url.replace(/&amp;/g, '&');
        const routed = routeHref(decodedUrl, options);
        if (!routed.safe) return escapeHtml(decodedUrl);
        const attrs = routed.external
            ? `href="${escapeHtml(routed.href)}" target="_blank" rel="noopener noreferrer"`
            : `href="${escapeHtml(routed.href)}"`;
        return stash(`<a ${attrs}>${escapeHtml(decodedUrl)}</a>`);
    });

    // 5. 图片 ![alt](src)
    text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_m, alt, src, title) => {
        const decodedSrc = src.replace(/&amp;/g, '&');
        const schemeMatch = decodedSrc.replace(/[\u0000-\u001F\u007F\s]+/g, '').match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
        let safeSrc = null;
        if (schemeMatch) {
            const scheme = schemeMatch[1].toLowerCase();
            if (scheme === 'http' || scheme === 'https') {
                safeSrc = decodedSrc;
            }
        } else if (!decodedSrc.startsWith('//')) {
            const resolved = resolveDocPath(options.currentFile || '', decodedSrc);
            if (resolved) {
                safeSrc = `./${resolved}`;
            }
        }
        if (!safeSrc) {
            return alt;
        }
        const titleAttr = title ? ` title="${title}"` : '';
        return stash(`<img src="${escapeHtml(safeSrc)}" alt="${alt}" loading="lazy"${titleAttr}>`);
    });

    // 6. 链接 [label](href)（允许 label 内部嵌套行内代码占位符与粗体/斜体）
    text = text.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_m, label, rawHref, title) => {
        const decodedHref = rawHref.replace(/&amp;/g, '&');
        const routed = routeHref(decodedHref, options);
        const renderedLabel = formatEmphasis(label);
        if (!routed.safe) {
            return renderedLabel;
        }

        const attrs = [`href="${escapeHtml(routed.href)}"`];
        if (routed.external) {
            attrs.push('target="_blank"', 'rel="noopener noreferrer"');
        }
        if (routed.docFile) {
            attrs.push(`data-doc-file="${escapeHtml(routed.docFile)}"`);
            if (routed.docHash) {
                attrs.push(`data-doc-hash="${escapeHtml(routed.docHash)}"`);
            }
        }
        if (title) {
            attrs.push(`title="${title}"`);
        }
        return stash(`<a ${attrs.join(' ')}>${renderedLabel}</a>`);
    });

    // 7. 粗体 / 删除线 / 斜体
    text = formatEmphasis(text);

    // 8. 还原占位符（支持嵌套占位符如链接内含行内代码）
    let prev;
    let guard = 0;
    do {
        prev = text;
        text = text.replace(/\u0000MDPH(\d+)\u0000/g, (_m, idx) => placeholders[Number(idx)] ?? '');
        guard += 1;
    } while (text !== prev && guard < 6);

    return text;
}

/**
 * 处理粗体、删除线与斜体（避免误伤下划线命名标识符如 config_save）
 * @param {string} text
 * @returns {string}
 */
function formatEmphasis(text) {
    let out = text;
    out = out.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
    out = out.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
    return out;
}

/**
 * 渲染围栏代码块 HTML（含语言标签与复制按钮）
 * @param {string} langRaw
 * @param {string[]} codeLines
 * @returns {string}
 */
function renderCodeBlock(langRaw, codeLines, options = {}) {
    const langClean = String(langRaw || '').trim().split(/\s+/)[0].replace(/[^a-zA-Z0-9_+-]/g, '');
    const langLabel = langClean || 'text';
    const langClass = langClean ? ` class="language-${escapeHtml(langClean.toLowerCase())}"` : '';
    const codeText = codeLines.join('\n');
    const copyLabel = escapeHtml((options && options.copyLabel) || '复制');

    return [
        '<div class="md-code-block">',
        '<div class="md-code-header">',
        `<span class="md-code-lang">${escapeHtml(langLabel)}</span>`,
        `<button type="button" class="md-code-copy" data-code-copy>${copyLabel}</button>`,
        '</div>',
        `<pre class="md-code-pre"><code${langClass}>${escapeHtml(codeText)}</code></pre>`,
        '</div>',
    ].join('');
}

/**
 * 拆分 GFM 表格行单元格（尊重行内代码中的竖线与转义竖线 \|）
 * @param {string} rowLine
 * @returns {string[]}
 */
function splitTableCells(rowLine) {
    let line = rowLine.trim();
    if (line.startsWith('|')) line = line.slice(1);
    if (line.endsWith('|') && !line.endsWith('\\|')) line = line.slice(0, -1);

    const cells = [];
    let current = '';
    let inCode = false;

    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '\\' && line[i + 1] === '|') {
            current += '|';
            i += 1;
            continue;
        }
        if (ch === '`') {
            inCode = !inCode;
            current += ch;
            continue;
        }
        if (ch === '|' && !inCode) {
            cells.push(current.trim());
            current = '';
            continue;
        }
        current += ch;
    }
    cells.push(current.trim());
    return cells;
}

/**
 * 解析 GFM 表格对齐分隔行，若非法则返回 null
 * @param {string} line
 * @returns {Array<'left'|'center'|'right'|null>|null}
 */
function parseTableAlignment(line) {
    const trimmed = line.trim();
    if (!trimmed.includes('|') && !/^:?-+:?$/.test(trimmed)) return null;
    const rawCells = splitTableCells(trimmed);
    if (rawCells.length === 0) return null;

    const aligns = [];
    for (const cell of rawCells) {
        if (!/^:?-{3,}:?$/.test(cell)) {
            return null;
        }
        const left = cell.startsWith(':');
        const right = cell.endsWith(':');
        if (left && right) aligns.push('center');
        else if (right) aligns.push('right');
        else if (left) aligns.push('left');
        else aligns.push(null);
    }
    return aligns;
}

/**
 * 判断一行是否为水平分隔线
 * @param {string} line
 * @returns {boolean}
 */
function isHorizontalRule(line) {
    return /^\s{0,3}(?:(\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line);
}

/**
 * 判断一行是否为列表项起始
 * @param {string} line
 * @returns {{ indent: number, ordered: boolean, marker: string, content: string, task: null|'checked'|'unchecked' }|null}
 */
function matchListItem(line) {
    const m = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (!m) return null;
    const indent = m[1].replace(/\t/g, '  ').length;
    const ordered = /\d+\./.test(m[2]);
    let content = m[3];
    let task = null;

    if (!ordered) {
        const taskMatch = content.match(/^\[([ xX])\]\s+(.*)$/);
        if (taskMatch) {
            task = taskMatch[1].toLowerCase() === 'x' ? 'checked' : 'unchecked';
            content = taskMatch[2];
        }
    }

    return { indent, ordered, marker: m[2], content, task };
}

/**
 * 判断一行是否开启新的块级元素（用于终止段落合并）
 * @param {string[]} lines
 * @param {number} idx
 * @returns {boolean}
 */
function isBlockStarter(lines, idx) {
    const line = lines[idx];
    if (!line || !line.trim()) return true;
    if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) return true;
    if (/^\s{0,3}#{1,6}\s+/.test(line)) return true;
    if (/^\s{0,3}>\s?/.test(line)) return true;
    if (isHorizontalRule(line)) return true;
    if (matchListItem(line)) return true;
    if (line.includes('|') && idx + 1 < lines.length && parseTableAlignment(lines[idx + 1])) {
        return true;
    }
    return false;
}

/**
 * 递归解析列表块（支持有序/无序/任务列表、多级缩进嵌套以及项内缩进代码块）
 * @param {string[]} lines
 * @param {number} startIdx
 * @param {number} baseIndent
 * @param {object} options
 * @returns {{ html: string, nextIdx: number }}
 */
function parseListBlock(lines, startIdx, baseIndent, options) {
    const first = matchListItem(lines[startIdx]);
    const listTag = first.ordered ? 'ol' : 'ul';
    const itemsHtml = [];
    let i = startIdx;

    while (i < lines.length) {
        const cur = matchListItem(lines[i]);
        if (!cur || cur.indent < baseIndent || cur.ordered !== first.ordered) {
            break;
        }
        if (cur.indent > baseIndent) {
            // 嵌套子列表归属前一项，由内层处理
            break;
        }

        const itemParts = [];
        const textLines = [cur.content];
        i += 1;

        while (i < lines.length) {
            const line = lines[i];

            // 空行：向前看，若后续仍是同级或更深缩进内容则继续，否则结束当前列表项
            if (!line.trim()) {
                let look = i + 1;
                while (look < lines.length && !lines[look].trim()) look += 1;
                if (look >= lines.length) {
                    i = look;
                    break;
                }
                const nextLine = lines[look];
                const nextItem = matchListItem(nextLine);
                if (nextItem && nextItem.indent <= baseIndent) {
                    i = look;
                    break;
                }
                const nextIndent = nextLine.match(/^(\s*)/)[1].replace(/\t/g, '  ').length;
                if (nextIndent > baseIndent) {
                    i = look;
                    continue;
                }
                i = look;
                break;
            }

            // 项内缩进围栏代码块（例如有序列表步骤中的 ```bash）
            const fenceMatch = line.match(/^(\s+)(`{3,}|~{3,})(.*)$/);
            if (fenceMatch) {
                const fenceIndent = fenceMatch[1].replace(/\t/g, '  ').length;
                if (fenceIndent > baseIndent) {
                    if (textLines.length) {
                        itemParts.push(textLines.map((l) => renderInline(l, options)).join('<br>'));
                        textLines.length = 0;
                    }
                    const fenceChar = fenceMatch[2][0];
                    const fenceLen = fenceMatch[2].length;
                    const lang = fenceMatch[3].trim();
                    const codeLines = [];
                    i += 1;
                    const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
                    while (i < lines.length && !closeRe.test(lines[i])) {
                        const rawCodeLine = lines[i];
                        // 剥离与围栏一致的前导缩进
                        const stripRe = new RegExp(`^ {0,${fenceIndent}}`);
                        codeLines.push(rawCodeLine.replace(/\t/g, '  ').replace(stripRe, ''));
                        i += 1;
                    }
                    if (i < lines.length) i += 1; // 跳过结束围栏
                    itemParts.push(renderCodeBlock(lang, codeLines, options));
                    continue;
                }
            }

            // 子列表（更深缩进）
            const subItem = matchListItem(line);
            if (subItem) {
                if (subItem.indent > baseIndent) {
                    if (textLines.length) {
                        itemParts.push(textLines.map((l) => renderInline(l, options)).join('<br>'));
                        textLines.length = 0;
                    }
                    const nested = parseListBlock(lines, i, subItem.indent, options);
                    itemParts.push(nested.html);
                    i = nested.nextIdx;
                    continue;
                }
                break;
            }

            // 普通续行（缩进大于当前项起始缩进，且不是新的顶层块）
            const lineIndent = line.match(/^(\s*)/)[1].replace(/\t/g, '  ').length;
            if (lineIndent > baseIndent) {
                textLines.push(line.trim());
                i += 1;
                continue;
            }

            break;
        }

        if (textLines.length) {
            itemParts.push(textLines.map((l) => renderInline(l, options)).join('<br>'));
        }

        if (cur.task) {
            const checkedAttr = cur.task === 'checked' ? ' checked' : '';
            itemsHtml.push(
                `<li class="md-task-item"><input type="checkbox" disabled${checkedAttr}><span>${itemParts.join('')}</span></li>`
            );
        } else {
            itemsHtml.push(`<li>${itemParts.join('')}</li>`);
        }
    }

    return {
        html: `<${listTag}>${itemsHtml.join('')}</${listTag}>`,
        nextIdx: i,
    };
}

/**
 * 将 Markdown 文本渲染为安全 HTML，并提取标题目录
 * @param {string} markdownText
 * @param {object} [options]
 * @param {string} [options.currentFile] - 当前文档相对路径（如 "README.zh-CN.md"）
 * @param {Set<string>|string[]} [options.knownFiles] - 站内已知 .md 文档路径集合
 * @param {string} [options.repoBlobBase] - GitHub 原文基址（如 "https://github.com/user/repo/blob/main"）
 * @returns {{ html: string, headings: Array<{ level: number, text: string, id: string }> }}
 */
export function renderMarkdown(markdownText, options = {}) {
    const normalized = String(markdownText || '').replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    const blocks = [];
    const headings = [];
    const usedIds = new Map();

    let i = 0;
    while (i < lines.length) {
        const line = lines[i];

        // 跳过空行
        if (!line.trim()) {
            i += 1;
            continue;
        }

        // 1. 围栏代码块
        const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
        if (fenceMatch) {
            const fenceChar = fenceMatch[1][0];
            const fenceLen = fenceMatch[1].length;
            const lang = fenceMatch[2].trim();
            const codeLines = [];
            i += 1;
            const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
            while (i < lines.length && !closeRe.test(lines[i])) {
                codeLines.push(lines[i]);
                i += 1;
            }
            if (i < lines.length) i += 1;
            blocks.push(renderCodeBlock(lang, codeLines, options));
            continue;
        }

        // 2. 标题 H1~H6（H1~H4 收录到 headings）
        const headingMatch = line.match(/^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/);
        if (headingMatch) {
            const level = headingMatch[1].length;
            const rawTitle = headingMatch[2].trim();
            const plainText = stripInlineMarkdown(rawTitle);
            const id = createHeadingId(plainText, usedIds);
            if (level <= 4) {
                headings.push({ level, text: plainText, id });
            }
            blocks.push(`<h${level} id="${escapeHtml(id)}">${renderInline(rawTitle, options)}</h${level}>`);
            i += 1;
            continue;
        }

        // 3. 水平分隔线
        if (isHorizontalRule(line)) {
            blocks.push('<hr>');
            i += 1;
            continue;
        }

        // 4. GFM 管道表格
        if (line.includes('|') && i + 1 < lines.length) {
            const aligns = parseTableAlignment(lines[i + 1]);
            if (aligns) {
                const headerCells = splitTableCells(line);
                const colCount = Math.max(headerCells.length, aligns.length);
                const ths = [];
                for (let c = 0; c < colCount; c++) {
                    const align = aligns[c];
                    const styleAttr = align ? ` style="text-align:${align}"` : '';
                    ths.push(`<th${styleAttr}>${renderInline(headerCells[c] || '', options)}</th>`);
                }

                const bodyRows = [];
                i += 2;
                while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
                    const rowCells = splitTableCells(lines[i]);
                    const tds = [];
                    for (let c = 0; c < colCount; c++) {
                        const align = aligns[c];
                        const styleAttr = align ? ` style="text-align:${align}"` : '';
                        tds.push(`<td${styleAttr}>${renderInline(rowCells[c] || '', options)}</td>`);
                    }
                    bodyRows.push(`<tr>${tds.join('')}</tr>`);
                    i += 1;
                }

                blocks.push(
                    `<div class="md-table-wrap"><table><thead><tr>${ths.join('')}</tr></thead><tbody>${bodyRows.join('')}</tbody></table></div>`
                );
                continue;
            }
        }

        // 5. 引用块（合并连续 > 行并支持多段）
        if (/^\s{0,3}>\s?/.test(line)) {
            const quoteParas = [];
            let currentPara = [];
            while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
                const content = lines[i].replace(/^\s{0,3}>\s?/, '');
                if (!content.trim()) {
                    if (currentPara.length) {
                        quoteParas.push(currentPara);
                        currentPara = [];
                    }
                } else {
                    currentPara.push(content.trim());
                }
                i += 1;
            }
            if (currentPara.length) {
                quoteParas.push(currentPara);
            }
            const innerHtml = quoteParas
                .map((para) => `<p>${para.map((l) => renderInline(l, options)).join('<br>')}</p>`)
                .join('');
            blocks.push(`<blockquote>${innerHtml}</blockquote>`);
            continue;
        }

        // 6. 有序 / 无序 / 任务列表
        const listStart = matchListItem(line);
        if (listStart) {
            const parsed = parseListBlock(lines, i, listStart.indent, options);
            blocks.push(parsed.html);
            i = parsed.nextIdx;
            continue;
        }

        // 7. 普通段落（合并连续普通文本行）
        const paraLines = [];
        while (i < lines.length && !isBlockStarter(lines, i)) {
            paraLines.push(lines[i].trim());
            i += 1;
        }
        if (paraLines.length) {
            blocks.push(`<p>${paraLines.map((l) => renderInline(l, options)).join('<br>')}</p>`);
        } else {
            // 兜底防止死循环
            blocks.push(`<p>${renderInline(line.trim(), options)}</p>`);
            i += 1;
        }
    }

    return {
        html: blocks.join('\n'),
        headings,
    };
}

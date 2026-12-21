//* This file is part of the MOOSE framework
//* https://www.mooseframework.org
//*
//* Licensed under LGPL 2.1, please see LICENSE for details
//* https://www.gnu.org/licenses/lgpl-2.1.html

// MooseDocs inline syntax: [!command](content), [key] references, and links to other pages.
import * as fs from 'fs';
import * as path from 'path';
import type MarkdownIt = require('markdown-it');
import { findContent, pageTitle } from './repo';
import { docState, documentPath, relativeHref } from './state';

type StateInline = MarkdownIt.StateInline;
type StateCore = MarkdownIt.StateCore;

/** A link to a page: an optional "*.md" path and an optional "#bookmark", as in MooseDocs. */
const PAGE_LINK = /^(?![a-z][\w+.-]*:)([^#]*\.md)?(#.*)?$/i;

function pushLink(state: StateInline, href: string, text: string, cls: string) {
    const open = state.push('link_open', 'a', 1);
    open.attrSet('href', href);
    open.attrSet('class', cls);
    state.push('text', '', 0).content = text;
    state.push('link_close', 'a', -1);
}

function pushHtml(state: StateInline, cls: string, text: string, title?: string) {
    const esc = state.md.utils.escapeHtml;
    const attr = title ? ` title="${esc(title)}"` : '';
    state.push('moosedocs_html', '', 0).content = `<span class="${cls}"${attr}>${esc(text)}</span>`;
}

/**
 * [!command](content) and [!command key=value]. Citations, parameters, and acronyms render as
 * styled text. !eqref and !ref link to their target. Other commands render as placeholders.
 */
function inlineCommand(state: StateInline, silent: boolean) {
    const src = state.src.slice(state.pos, state.posMax);
    const m = /^\[!(\w+)(?:!([^\s\]]+))? *(\w+=[^\]]*)?\](?:\(([^)]*)\))?/.exec(src);
    if (!m) return false;
    if (silent) return true;

    const [raw, name, , , content = ''] = m;
    const doc = docState(state.env);
    if (name.startsWith('cite')) {
        pushHtml(state, 'moosedocs-cite', `[${content.split(/\s*,\s*/).join(', ')}]`);
    } else if (name === 'param') {
        pushHtml(state, 'moosedocs-param', content.split('/').pop() ?? content, content);
    } else if (name === 'ac') {
        pushHtml(state, 'moosedocs-ac', content);
    } else if ((name === 'eqref' || name === 'ref') && doc.targets.has(content.replace(/^.*\.md#/, ''))) {
        const target = doc.targets.get(content.replace(/^.*\.md#/, ''))!;
        pushLink(state, target.href, target.text, 'moosedocs-ref');
    } else {
        pushHtml(state, 'moosedocs-placeholder', raw);
    }
    state.pos += raw.length;
    return true;
}

/**
 * [key] shortcut links. A key that is an equation label or a float id renders as "Eq. (N)" or
 * "Figure N". A key that names a page becomes a link, which resolveLinks completes.
 */
function shortcutLink(state: StateInline, silent: boolean) {
    const src = state.src.slice(state.pos, state.posMax);
    const m = /^\[([^\s\[\]!][^\s\[\]]*)\](?![(\[])/.exec(src);
    if (!m) return false;
    const key = m[1];
    const target = docState(state.env).targets.get(key);
    const page = PAGE_LINK.exec(key)?.[1];
    if (!target && !page) return false;
    if (!silent) {
        if (target) pushLink(state, target.href, target.text, 'moosedocs-ref');
        else {
            const open = state.push('link_open', 'a', 1);
            open.attrSet('href', key);
            state.push('link_close', 'a', -1);
        }
    }
    state.pos += m[0].length;
    return true;
}

/** The page that `href` names, relative to the document or else by name in the content. */
function resolvePage(file: string, href: string): string | undefined {
    const relative = path.resolve(path.dirname(file), href);
    if (!href.startsWith('/') && fs.existsSync(relative)) return relative;
    return findContent(file, href);
}

/**
 * Mark links to "*.md" pages, so that resolveLinks can point them at the page. An empty link
 * gets a text token for the page title.
 */
function markLinks(state: StateCore) {
    for (const block of state.tokens) {
        const children = block.children ?? [];
        for (let i = 0; i < children.length; i++) {
            const token = children[i];
            if (token.type !== 'link_open' || token.attrGet('class') === 'moosedocs-ref') continue;
            const href = token.attrGet('href') ?? '';
            let decoded = href;
            try {
                decoded = decodeURI(href);
            } catch {
                // Keep the encoded href.
            }
            const [, name, bookmark = ''] = PAGE_LINK.exec(decoded) ?? [];
            if (!name) continue;
            let title: MarkdownIt.Token | undefined;
            if (children[i + 1]?.type === 'link_close') {
                title = new state.Token('text', '', 0);
                title.content = decoded;
                children.splice(i + 1, 0, title);
            }
            token.meta = { ...token.meta, moosedocsLink: { href, name, bookmark, title } };
        }
    }
}

/**
 * Point the marked links at the page found in the content directories, and set the page
 * titles. This runs before rendering, because the link rule of VS Code records the href
 * before it calls the link rules of plugins.
 */
function resolveLinks(md: MarkdownIt, tokens: MarkdownIt.Token[], env: any) {
    const file = documentPath(env);
    for (const block of tokens) {
        for (const token of block.children ?? []) {
            const link = token.meta?.moosedocsLink;
            if (!link) continue;
            const page = file && resolvePage(file, link.name);
            token.attrSet('href', page ? md.normalizeLink(relativeHref(file!, page) + link.bookmark) : link.href);
            if (link.title) link.title.content = page ? pageTitle(page) : link.name + link.bookmark;
        }
    }
}

export function inlinePlugin(md: MarkdownIt) {
    md.inline.ruler.before('link', 'moosedocs_command', inlineCommand);
    md.inline.ruler.before('link', 'moosedocs_shortcut', shortcutLink);
    md.core.ruler.after('inline', 'moosedocs_links', markLinks);
    const render = md.renderer.render.bind(md.renderer);
    md.renderer.render = (tokens, options, env) => {
        resolveLinks(md, tokens, env);
        return render(tokens, options, env);
    };
}

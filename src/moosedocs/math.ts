//* This file is part of the MOOSE framework
//* https://www.mooseframework.org
//*
//* Licensed under LGPL 2.1, please see LICENSE for details
//* https://www.gnu.org/licenses/lgpl-2.1.html

// LaTeX math as MooseDocs reads it: \begin{equation} blocks, $$...$$, and $...$.
import * as katex from 'katex';
import type MarkdownIt = require('markdown-it');
import { docState } from './state';

type StateBlock = MarkdownIt.StateBlock;
type StateInline = MarkdownIt.StateInline;

/** KaTeX HTML for `tex`. Invalid TeX renders as a red "katex-error" span. */
export function renderTex(tex: string, displayMode: boolean): string {
    return katex.renderToString(tex, { displayMode, throwOnError: false });
}

/**
 * A \begin{equation} or \begin{equation*} block. The block starts and ends at the start of a
 * line, as in MooseDocs, and may interrupt a paragraph. As in MooseDocs, only the equations
 * with a \label{...} get a number.
 */
function equationBlock(state: StateBlock, startLine: number, endLine: number, silent: boolean) {
    const begin = state.bMarks[startLine] + state.tShift[startLine];
    const open = /^\\begin\{(equation\*?)\}/.exec(state.src.slice(begin, state.eMarks[startLine]));
    if (!open) return false;
    if (silent) return true;

    const close = `\\end{${open[1]}}`;
    let line = startLine;
    while (++line < endLine) {
        const start = state.bMarks[line] + state.tShift[line];
        if (state.src.startsWith(close, start)) break;
    }
    if (line >= endLine) return false;

    let tex = state.src.slice(begin + open[0].length, state.bMarks[line] + state.tShift[line]);
    const label = /\\label\{(.*?)\}/.exec(tex);
    if (label) tex = tex.replace(label[0], '');
    pushEquation(state, tex, label?.[1], [startLine, line + 1]);
    state.line = line + 1;
    return true;
}

/** Push a display equation. An equation with a label gets the next number. */
export function pushEquation(state: StateBlock, tex: string, label: string | undefined,
    map: [number, number]) {
    const token = state.push('moosedocs_equation', 'div', 0);
    token.block = true;
    token.map = map;
    token.content = tex.trim();
    if (label) {
        const doc = docState(state.env);
        const number = ++doc.equations;
        doc.targets.set(label, { text: `Eq. (${number})`, href: `#${label}` });
        token.meta = { label, number };
    }
}

/**
 * Inline math. "$$...$$" renders in display mode. "$...$" follows MooseDocs: the text after the
 * opening "$" and before the closing "$" is not whitespace, and the math may span lines.
 */
function mathInline(state: StateInline, silent: boolean) {
    const src = state.src;
    const start = state.pos;
    if (src.charCodeAt(start) !== 0x24 /* $ */) return false;

    const display = src.startsWith('$$', start);
    const delim = display ? '$$' : '$';
    const from = start + delim.length;
    if (from >= state.posMax || (!display && /\s/.test(src[from]))) return false;
    let end = src.indexOf(delim, from + (display ? 0 : 1));
    while (!display && end !== -1 && /\s/.test(src[end - 1])) end = src.indexOf(delim, end + 1);
    if (end === -1 || end + delim.length > state.posMax) return false;

    if (!silent) {
        const token = state.push('moosedocs_math_inline', 'span', 0);
        token.content = src.slice(from, end);
        token.meta = { display };
    }
    state.pos = end + delim.length;
    return true;
}

export function mathPlugin(md: MarkdownIt) {
    md.block.ruler.before('fence', 'moosedocs_equation', equationBlock, {
        alt: ['paragraph', 'reference', 'blockquote', 'list'],
    });
    md.inline.ruler.before('escape', 'moosedocs_math_inline', mathInline);

    md.renderer.rules.moosedocs_equation = (tokens, idx) => {
        const { content, meta } = tokens[idx];
        const id = meta ? ` id="${md.utils.escapeHtml(meta.label)}"` : '';
        const number = meta ? `<span class="moosedocs-equation-number">(${meta.number})</span>` : '';
        return `<div class="moosedocs-equation"${id}>` +
            `<div class="moosedocs-equation-body">${renderTex(content, true)}</div>${number}</div>\n`;
    };
    md.renderer.rules.moosedocs_math_inline = (tokens, idx) =>
        renderTex(tokens[idx].content, tokens[idx].meta.display);
}

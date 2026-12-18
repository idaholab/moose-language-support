//* This file is part of the MOOSE framework
//* https://www.mooseframework.org
//*
//* Licensed under LGPL 2.1, please see LICENSE for details
//* https://www.gnu.org/licenses/lgpl-2.1.html

// MooseDocs block commands: !media, !listing, !table, !alert, and !equation. Other commands
// render as a muted one-line placeholder.
import * as fs from 'fs';
import * as path from 'path';
import type MarkdownIt = require('markdown-it');
import { extractBlocks, readInput, removeBlocks } from './hit';
import { pushEquation } from './math';
import { findContent, findProjectFile } from './repo';
import { addFloat, DocState, docState, documentPath, parseSettings, relativeHref } from './state';

type StateBlock = MarkdownIt.StateBlock;
type RenderRule = MarkdownIt.Renderer.RenderRule;

/** One parsed command. The content lines are [contentStart, contentEnd). */
interface Command {
    subcommand: string;
    settings: Record<string, string>;
    contentStart: number;
    contentEnd: number;
}

const LANGUAGES: Record<string, string> = {
    C: 'cpp', h: 'cpp', cpp: 'cpp', hpp: 'cpp', py: 'python', i: 'ini', md: 'markdown',
    sh: 'bash', yml: 'yaml', yaml: 'yaml', cmake: 'cmake', csv: 'text', txt: 'text',
};
const VIDEO = new Set(['mp4', 'webm', 'ogg', 'ogv']);

function lineText(state: StateBlock, line: number): string {
    return state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]);
}

function pushHtml(state: StateBlock, html: string) {
    state.push('moosedocs_html', '', 0).content = html;
}

/** Tokenize lines [start, end) as nested markdown, as markdown-it-container does. */
function tokenizeLines(state: StateBlock, start: number, end: number) {
    const { parentType, lineMax } = state;
    state.parentType = 'moosedocs' as any;
    state.lineMax = end;
    state.md.block.tokenize(state, start, end);
    state.parentType = parentType;
    state.lineMax = lineMax;
}

/** Push an inline token, so the caption or title renders as markdown. */
function pushInline(state: StateBlock, content: string, line: number) {
    const token = state.push('inline', '', 0);
    token.content = content;
    token.map = [line, line + 1];
    token.children = [];
}

function pushCaption(state: StateBlock, doc: DocState, cmd: Command, prefix: string, line: number) {
    const { id, caption } = cmd.settings;
    const number = addFloat(doc, prefix, id);
    if (number === undefined && !caption) return;
    state.push('moosedocs_caption_open', 'figcaption', 1);
    if (number !== undefined)
        pushHtml(state, `<span class="moosedocs-caption-prefix">${prefix} ${number}: </span>`);
    pushInline(state, caption ?? '', line);
    state.push('moosedocs_caption_close', 'figcaption', -1);
}

function floatOpen(state: StateBlock, cmd: Command, kind: string) {
    const token = state.push('moosedocs_float_open', 'figure', 1);
    token.attrSet('class', `moosedocs-float moosedocs-${kind}`);
    if (cmd.settings.id) token.attrSet('id', cmd.settings.id);
    if (cmd.settings.style) token.attrSet('style', cmd.settings.style);
}

function placeholderHtml(md: MarkdownIt, text: string): string {
    return `<div class="moosedocs-placeholder">${md.utils.escapeHtml(text)}</div>\n`;
}

function placeholder(state: StateBlock, text: string) {
    pushHtml(state, placeholderHtml(state.md, text));
}

/**
 * Parse !media. The image renders at render time, because only then does VS Code supply the
 * document path that the file lookup needs.
 */
function media(state: StateBlock, cmd: Command, line: number) {
    floatOpen(state, cmd, 'media');
    const token = state.push('moosedocs_media', '', 0);
    token.meta = { name: cmd.subcommand, image: new state.Token('image', 'img', 0) };
    pushCaption(state, docState(state.env), cmd, 'Figure', line);
    state.push('moosedocs_float_close', 'figure', -1);
}

/** Render !media. The image goes through the image rule, which VS Code wraps. */
function renderMedia(md: MarkdownIt): RenderRule {
    return (tokens, idx, options, env, self) => {
        const { name, image } = tokens[idx].meta;
        const file = documentPath(env);
        const found = /^https?:/.test(name) ? name : file && findContent(file, name);
        if (!found)
            return placeholderHtml(md, `!media ${name} (file not found)`);

        const src = md.normalizeLink(found === name ? name : relativeHref(file!, found));
        if (VIDEO.has(path.extname(name).slice(1).toLowerCase()))
            return `<video controls src="${md.utils.escapeHtml(src)}"></video>`;
        // Reset the attributes, since the image rule of VS Code edits them and tokens are cached.
        image.attrs = [['src', src], ['alt', '']];
        image.children = [];
        return self.rules.image!([image], 0, options, env, self);
    };
}

/** Convert a Python regex to JavaScript: named groups and named backreferences. */
function pythonRegex(pattern: string): RegExp {
    // Python's default re-flags for listings are re.M|re.S. The "d" flag records group indices.
    return new RegExp(pattern.replace(/\(\?P</g, '(?<').replace(/\(\?P=(\w+)\)/g, '\\k<$1>'), 'msd');
}

/**
 * The listing text selected by the settings, with MooseDocs' extractContent semantics:
 * "re" wins over "line", which wins over "start" and "end".
 */
function extract(content: string, s: Record<string, string>): string {
    const lines = content.split('\n');
    if (s.re !== undefined) {
        const m = pythonRegex(s.re).exec(content);
        if (!m) throw new Error(`re did not match: ${s.re}`);
        if (m.groups?.content !== undefined) content = m.groups.content;
        else if ((m as any).indices?.groups?.remove) {
            const [from, to] = (m as any).indices.groups.remove;
            content = content.slice(0, from) + content.slice(to);
        }
        else content = m[0];
    } else if (s.line !== undefined) {
        const hits = lines.filter((l) => l.includes(s.line));
        if (!hits.length) throw new Error(`line not found: ${s.line}`);
        content = hits[hits.length - 1];
    } else if (s.start !== undefined || s.end !== undefined) {
        let first = 0;
        let last = lines.length;
        if (s.start) {
            const i = lines.findIndex((l) => l.includes(s.start));
            if (i >= 0) first = s['include-start']?.toLowerCase() === 'false' ? i + 1 : i;
        }
        if (s.end) {
            const i = lines.findIndex((l, j) => j >= first && l.includes(s.end));
            if (i >= 0) last = s['include-end']?.toLowerCase() === 'true' ? i + 1 : i;
        }
        content = lines.slice(first, last).join('\n');
    }
    // MooseDocs strips the "//*" and "#*" license header and blank lines at the ends.
    return content.replace(/^(#\*|\/\/\*).*\n/gm, '').replace(/^\n+|\n+$/g, '').replace(/\n{3,}/g, '\n\n');
}

/** Parse !listing. The file is read at render time, as for !media. */
function listing(state: StateBlock, cmd: Command, line: number) {
    floatOpen(state, cmd, 'listing');
    pushCaption(state, docState(state.env), cmd, 'Listing', line);
    const token = state.push('moosedocs_listing', '', 0);
    token.meta = { name: cmd.subcommand, settings: cmd.settings, fence: new state.Token('fence', 'code', 0) };
    state.push('moosedocs_float_close', 'figure', -1);
}

/** Render !listing as a fenced code block, so the preview highlights it. */
function renderListing(md: MarkdownIt): RenderRule {
    return (tokens, idx, options, env, self) => {
        const { name, settings, fence } = tokens[idx].meta;
        const doc = documentPath(env);
        const file = doc && name ? findProjectFile(doc, name) : undefined;
        if (!file)
            return placeholderHtml(md, `!listing ${name} (file not found)`);
        try {
            // As in MooseDocs, block= and remove= apply to input files and replace the other settings.
            const hit = /\.(i|hit)$|tests$/.test(file) && (settings.block || settings.remove);
            fence.content = (hit
                ? removeBlocks(extractBlocks(readInput(file), settings.block ?? ''), settings.remove ?? '')
                : extract(fs.readFileSync(file, 'utf8'), settings)) + '\n';
        } catch (err) {
            return placeholderHtml(md, `!listing ${name} (${(err as Error).message})`);
        }
        fence.info = settings.language ?? LANGUAGES[path.extname(file).slice(1)] ?? '';
        fence.markup = '```';
        return self.rules.fence!([fence], 0, options, env, self);
    };
}

/** Parse !table: a caption, numbered when it has an id, above the Markdown table that follows. */
function table(state: StateBlock, cmd: Command, line: number) {
    floatOpen(state, cmd, 'table');
    pushCaption(state, docState(state.env), cmd, 'Table', line);
    tokenizeLines(state, cmd.contentStart, cmd.contentEnd);
    state.push('moosedocs_float_close', 'figure', -1);
}

function alert(state: StateBlock, cmd: Command, line: number) {
    const brand = cmd.subcommand || 'note';
    const box = state.push('moosedocs_alert_open', 'div', 1);
    box.attrSet('class', `moosedocs-alert moosedocs-alert-${brand}`);
    state.push('moosedocs_alert_title_open', 'div', 1).attrSet('class', 'moosedocs-alert-title');
    const prefix = cmd.settings.prefix?.toLowerCase() === 'false' ? '' : brand.toUpperCase();
    const title = cmd.settings.title ?? '';
    pushInline(state, prefix && title ? `${prefix}: ${title}` : prefix || title, line);
    state.push('moosedocs_alert_title_close', 'div', -1);
    state.push('moosedocs_alert_content_open', 'div', 1).attrSet('class', 'moosedocs-alert-content');
    tokenizeLines(state, cmd.contentStart, cmd.contentEnd);
    state.push('moosedocs_alert_content_close', 'div', -1);
    state.push('moosedocs_alert_close', 'div', -1);
}

/**
 * A MooseDocs block command, "!name subcommand key=value ...", which starts a block. Indented
 * lines continue the settings. The first line that is not indented starts the content. The
 * command ends at a blank line, or for "!name! ..." at the line "!name-end!".
 */
function commandBlock(state: StateBlock, startLine: number, endLine: number, silent: boolean) {
    if (state.sCount[startLine] - state.blkIndent >= 4) return false;
    const first = /^!(\w+)(!?)(?: |$)/.exec(lineText(state, startLine));
    if (!first) return false;
    if (silent) return true;
    const [, name, bang] = first;

    let line = startLine + 1;
    while (line < endLine && !state.isEmpty(line) && state.sCount[line] > state.blkIndent) line++;
    const header = Array.from({ length: line - startLine }, (_, i) => lineText(state, startLine + i))
        .join(' ');

    let contentEnd = line;
    let next: number;
    if (bang) {
        const end = `!${name}-end!`;
        while (contentEnd < endLine && lineText(state, contentEnd).trim() !== end) contentEnd++;
        next = Math.min(contentEnd + 1, endLine);
    } else {
        while (contentEnd < endLine && !state.isEmpty(contentEnd)) contentEnd++;
        next = contentEnd;
    }

    // As in MooseDocs, a first word that contains "=" is a setting, not a subcommand.
    const rest = header.slice(first[0].length).trim();
    const word = /^\S*/.exec(rest)![0];
    const subcommand = word.includes('=') ? '' : word;
    const cmd: Command = {
        subcommand,
        settings: parseSettings(subcommand ? rest.slice(word.length) : rest),
        contentStart: line, contentEnd,
    };

    if (name === 'media') media(state, cmd, startLine);
    else if (name === 'listing') listing(state, cmd, startLine);
    else if (name === 'alert') alert(state, cmd, startLine);
    else if (name === 'table') table(state, cmd, startLine);
    else if (name === 'equation') {
        const tex = Array.from({ length: contentEnd - line }, (_, i) => lineText(state, line + i)).join('\n');
        pushEquation(state, tex, cmd.settings.id, [startLine, next]);
    }
    else {
        placeholder(state, lineText(state, startLine));
        tokenizeLines(state, cmd.contentStart, cmd.contentEnd);
    }
    state.line = next;
    return true;
}

export function commandPlugin(md: MarkdownIt) {
    md.block.ruler.before('paragraph', 'moosedocs_command', commandBlock);
    md.renderer.rules.moosedocs_html = (tokens, idx) => tokens[idx].content;
    md.renderer.rules.moosedocs_media = renderMedia(md);
    md.renderer.rules.moosedocs_listing = renderListing(md);
}

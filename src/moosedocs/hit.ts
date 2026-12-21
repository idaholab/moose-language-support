//* This file is part of the MOOSE framework
//* https://www.mooseframework.org
//*
//* Licensed under LGPL 2.1, please see LICENSE for details
//* https://www.gnu.org/licenses/lgpl-2.1.html

// The block= and remove= settings of !listing for HIT input files, with the semantics of
// MooseDocs' InputListingCommand. The text keeps its formatting, since MooseDocs reformats
// it with pyhit only for display.
import * as fs from 'fs';
import * as path from 'path';

/**
 * The text of an input file with each "!include file" line replaced by the expanded text of
 * that file, which is relative to the including file, as HIT reads it.
 */
export function readInput(file: string, seen = new Set<string>()): string {
    if (seen.has(file)) throw new Error(`recursive !include: ${file}`);
    seen.add(file);
    const text = fs.readFileSync(file, 'utf8').replace(/^[ \t]*!include[ \t]+(\S+)[^\n]*$/gm,
        (_, name) => readInput(path.resolve(path.dirname(file), name), seen).replace(/\n$/, ''));
    seen.delete(file);
    return text;
}

/** A block of an input file. Its text is the lines [start, end]. */
interface Block {
    name: string;
    /** The path from the root, such as "/Kernels/diff". */
    fullpath: string;
    start: number;
    end: number;
    parent?: Block;
    /** The full path that the header line names, or undefined for a top-level header. */
    header?: string;
    /** The lines [start, end] of each parameter. */
    params: Map<string, [number, number]>;
}

/** The part of `line` before a comment that starts outside of quotes. */
function code(line: string): string {
    let quote = '';
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quote) {
            if (c === quote) quote = '';
        } else if (c === "'" || c === '"') quote = c;
        else if (c === '#') return line.slice(0, i);
    }
    return line;
}

/** The blocks of an input file in file order, which is the pre-order of the block tree. */
function parse(lines: string[]): Block[] {
    const root: Block = { name: '', fullpath: '', start: 0, end: lines.length - 1, params: new Map() };
    const blocks: Block[] = [];
    // Each entry holds the blocks that one header opens. A header such as "[a/b]" opens the
    // nested blocks a and b, and one "[]" closes both.
    const stack: Block[][] = [[root]];
    const top = () => stack[stack.length - 1][stack[stack.length - 1].length - 1];
    let quote = '';
    let param: [number, number] | undefined;
    for (let i = 0; i < lines.length; i++) {
        // A quoted value can span lines.
        if (quote) {
            if (lines[i].includes(quote)) quote = '';
            param![1] = i;
            continue;
        }
        const text = code(lines[i]).trim();
        const header = /^\[\s*([^\]]*?)\s*\]/.exec(text);
        if (header) {
            const name = header[1].replace(/^\.\//, '');
            if (name === '' || name === '..' || name === '../') {
                for (const block of stack[stack.length - 1]) block.end = i;
                if (stack.length > 1) stack.pop();
            } else {
                const opened: Block[] = [];
                let parent = top();
                for (const part of name.split('/').filter((p) => p)) {
                    const block: Block = { name: part, fullpath: `${parent.fullpath}/${part}`, start: i,
                        end: lines.length - 1, parent, params: new Map() };
                    blocks.push(block);
                    opened.push(block);
                    parent = block;
                }
                if (top() !== root)
                    for (const block of opened) block.header = parent.fullpath.slice(1);
                stack.push(opened);
            }
            continue;
        }
        const assign = /^([^\s=[\]]+)\s*=\s*(.*)$/.exec(text);
        if (assign) {
            param = [i, i];
            top().params.set(assign[1], param);
            const value = assign[2];
            if ((value[0] === "'" || value[0] === '"') && !value.slice(1).includes(value[0]))
                quote = value[0];
        }
    }
    return blocks;
}

/**
 * The text of each named block, separated by blank lines. As in MooseDocs, a name matches the
 * first block with the same last path component, or else the first block whose path ends with
 * it. The header of a nested block shows its full path.
 */
export function extractBlocks(content: string, names: string): string {
    const lines = content.split('\n');
    const blocks = parse(lines);
    const out: string[] = [];
    for (const name of names.split(/\s+/).filter((n) => n)) {
        const key = name.replace(/\/+$/, '');
        const last = key.split('/').pop();
        const block = blocks.find((b) => b.name === last) ?? blocks.find((b) => b.fullpath.endsWith(key));
        if (!block) throw new Error(`block not found: ${name}`);
        // Remove the indentation of the header from every line.
        const leading = (l: string) => /^\s*/.exec(l)![0].length;
        const indent = leading(lines[block.start]);
        const text = lines.slice(block.start, block.end + 1).map((l) => l.slice(Math.min(indent, leading(l))));
        if (block.header)
            text[0] = text[0].replace(/\[[^\]]*\]/, `[${block.header}]`);
        out.push(text.join('\n'));
    }
    return out.length ? out.join('\n\n') : content;
}

/**
 * Remove each named block or parameter. As in MooseDocs, a name removes the first block whose
 * path ends with it, or the parameter "param" of the block "path" for the name "path/param".
 */
export function removeBlocks(content: string, names: string): string {
    let lines = content.split('\n');
    for (const name of names.split(/\s+/).filter((n) => n)) {
        let range: [number, number] | undefined;
        for (const block of parse(lines)) {
            if (block.fullpath.endsWith(name)) {
                range = [block.start, block.end];
            } else if (name.includes('/')) {
                const split = name.lastIndexOf('/');
                const path = name.slice(0, split).replace(/^\/+|\/+$/g, '');
                if (block.fullpath.slice(1) === path) range = block.params.get(name.slice(split + 1));
            }
            if (range) break;
        }
        if (!range) throw new Error(`block or parameter not found: ${name}`);
        lines = [...lines.slice(0, range[0]), ...lines.slice(range[1] + 1)];
    }
    return lines.join('\n');
}

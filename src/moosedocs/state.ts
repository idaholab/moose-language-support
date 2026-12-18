//* This file is part of the MOOSE framework
//* https://www.mooseframework.org
//*
//* Licensed under LGPL 2.1, please see LICENSE for details
//* https://www.gnu.org/licenses/lgpl-2.1.html

// State shared by the MooseDocs rules, and helpers they have in common.
import * as path from 'path';

/** A reference target: the text that [key] renders and the element it links to. */
export interface Target {
    text: string;
    href: string;
}

/** State for one parse, kept on the markdown-it `env` object. */
export interface DocState {
    /** Equation labels and float ids, filled during block parsing. */
    targets: Map<string, Target>;
    /** Number of labeled equations so far. */
    equations: number;
    /** Number of floats so far for each prefix, such as "Figure". */
    floats: Map<string, number>;
}

/** The parse state stored on `env`. */
export function docState(env: any): DocState {
    if (!env.moosedocs)
        env.moosedocs = { targets: new Map(), equations: 0, floats: new Map() };
    return env.moosedocs;
}

/**
 * The path of the document. VS Code sets `env.currentDocument`, a vscode.Uri, when it renders
 * the tokens. It does not set it when it parses them, so only render rules can use the path.
 */
export function documentPath(env: any): string | undefined {
    const uri = env?.currentDocument;
    return uri && (uri.scheme ?? 'file') === 'file' ? uri.fsPath : undefined;
}

/** Add a numbered float and return its number. Floats without an id are not numbered. */
export function addFloat(state: DocState, prefix: string, id: string | undefined): number | undefined {
    if (!id)
        return undefined;
    const number = (state.floats.get(prefix) ?? 0) + 1;
    state.floats.set(prefix, number);
    state.targets.set(id, { text: `${prefix} ${number}`, href: `#${id}` });
    return number;
}

/** A path from the directory of `file` to `target`, with '/' separators. */
export function relativeHref(file: string, target: string): string {
    return path.relative(path.dirname(file), target).split(path.sep).join('/');
}

/**
 * Parse MooseDocs "key=value" settings. A value runs to the next " key=" or to the end, so
 * values can contain spaces. "\=" is a literal "=". This matches MooseDocs' SETTINGS_RE.
 */
export function parseSettings(raw: string): Record<string, string> {
    const settings: Record<string, string> = {};
    const re = /([^\s\\=]+)=(.*?)(?=\s[^\s\\=]+=|$)/g;
    for (const m of raw.replace(/\n/g, ' ').matchAll(re))
        settings[m[1].trim()] = m[2].trim().replace(/\\=/g, '=');
    return settings;
}

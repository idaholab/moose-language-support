//* This file is part of the MOOSE framework
//* https://www.mooseframework.org
//*
//* Licensed under LGPL 2.1, please see LICENSE for details
//* https://www.gnu.org/licenses/lgpl-2.1.html

// File lookup for MooseDocs pages: the repository root, its doc/content directories, and
// suffix matching of page names, as MooseDocs resolves them.
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';

/** Seconds that a cached directory listing stays valid, so new files appear without a reload. */
const CACHE_SECONDS = 30;

interface Cached<T> {
    time: number;
    value: T;
}

function cached<T>(cache: Map<string, Cached<T>>, key: string, build: () => T): T {
    const now = Date.now() / 1000;
    const hit = cache.get(key);
    if (hit && now - hit.time < CACHE_SECONDS) return hit.value;
    const value = build();
    cache.set(key, { time: now, value });
    return value;
}

const isDir = (p: string) => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
const isFile = (p: string) => fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;

/** The directory that holds `.git` above `file`, or the directory of `file` if there is none. */
export function repoRoot(file: string): string {
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
        if (fs.existsSync(path.join(dir, '.git'))) return dir;
        if (path.dirname(dir) === dir) return path.dirname(file);
    }
}

/**
 * The content directories to search: the nearest doc/content at or above `file`, then
 * framework/doc/content, modules/doc/content, and modules/<name>/doc/content of the repository.
 */
export function contentDirs(file: string): string[] {
    const root = repoRoot(file);
    const dirs: string[] = [];
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
        if (path.basename(dir) === 'content' && path.basename(path.dirname(dir)) === 'doc') {
            dirs.push(dir);
            break;
        }
        if (isDir(path.join(dir, 'doc', 'content'))) {
            dirs.push(path.join(dir, 'doc', 'content'));
            break;
        }
        if (dir === root || path.dirname(dir) === dir) break;
    }
    dirs.push(path.join(root, 'framework', 'doc', 'content'), path.join(root, 'modules', 'doc', 'content'));
    const modules = path.join(root, 'modules');
    if (isDir(modules))
        for (const name of fs.readdirSync(modules).sort())
            dirs.push(path.join(modules, name, 'doc', 'content'));
    return [...new Set(dirs)].filter(isDir);
}

const fileIndex = new Map<string, Cached<string[]>>();

/**
 * Paths of the files under `dir`, relative to it with '/' separators. The walk follows
 * symbolic links to directories, such as MOOSE's content/large_media, and visits each
 * directory once.
 */
function contentFiles(dir: string): string[] {
    return cached(fileIndex, dir, () => {
        const out: string[] = [];
        const seen = new Set<string>();
        const walk = (rel: string) => {
            const abs = path.join(dir, rel);
            const real = fs.realpathSync(abs);
            if (seen.has(real)) return;
            seen.add(real);
            for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
                if (entry.name.startsWith('.')) continue;
                const child = rel ? `${rel}/${entry.name}` : entry.name;
                if (entry.isDirectory() || (entry.isSymbolicLink() && isDir(path.join(dir, child))))
                    walk(child);
                else out.push(child);
            }
        };
        walk('');
        return out;
    });
}

/** True if `rel` equals `name` or ends with it at a path component boundary. */
function suffixMatch(rel: string, name: string): boolean {
    return rel === name || rel.endsWith('/' + name);
}

/**
 * Absolute path of the content file `name`, such as "Foo.md", "/source/Foo.md", or
 * "media/foo.png". Like MooseDocs, match the end of the path in any content directory.
 */
export function findContent(file: string, name: string): string | undefined {
    const key = name.replace(/^\/+/, '');
    const dirs = contentDirs(file);
    const direct = dirs.map((d) => path.join(d, key)).find(isFile);
    if (direct) return direct;
    for (const dir of dirs) {
        const rel = contentFiles(dir).find((r) => suffixMatch(r, key));
        if (rel) return path.join(dir, rel);
    }
    return undefined;
}

const gitFiles = new Map<string, Cached<string[]>>();

/**
 * Absolute path of a !listing file. Try `name` relative to the repository root, then the
 * tracked file whose path ends with `name`, as MooseDocs does.
 */
export function findProjectFile(file: string, name: string): string | undefined {
    const root = repoRoot(file);
    const direct = path.join(root, name);
    if (isFile(direct)) return direct;
    const files = cached(gitFiles, root, () => {
        try {
            const out = execFileSync('git', ['-C', root, 'ls-files'], { maxBuffer: 1 << 28 });
            return out.toString().split('\n');
        } catch {
            return [];
        }
    });
    const rel = files.find((r) => r.endsWith(name));
    return rel ? path.join(root, rel) : undefined;
}

/** The text of the first level-one heading of a page, or its file name without ".md". */
export function pageTitle(page: string): string {
    try {
        const match = /^#[ \t]+(.+?)[ \t]*$/m.exec(fs.readFileSync(page, 'utf8'));
        if (match) return match[1];
    } catch {
        // Fall back to the file name.
    }
    return path.basename(page, '.md');
}

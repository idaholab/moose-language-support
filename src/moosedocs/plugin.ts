//* This file is part of the MOOSE framework
//* https://www.mooseframework.org
//*
//* Licensed under LGPL 2.1, please see LICENSE for details
//* https://www.gnu.org/licenses/lgpl-2.1.html

// The markdown-it plugin that renders MooseDocs syntax.
import type MarkdownIt = require('markdown-it');
import { commandPlugin } from './commands';
import { inlinePlugin } from './inline';
import { mathPlugin } from './math';

export function mooseDocsPlugin(md: MarkdownIt) {
    mathPlugin(md);
    commandPlugin(md);
    inlinePlugin(md);
}

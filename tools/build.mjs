#!/usr/bin/env node
/** Builds `dist/`: compiled sources and declarations, plus the WASM binding beside the compiled core. */
import {execFileSync} from 'node:child_process';
import {cpSync, rmSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
rmSync(join(root, 'dist'), {recursive: true, force: true});
execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(root, 'tsconfig.build.json')], {stdio: 'inherit'});
cpSync(join(root, 'core/wasm'), join(root, 'dist/core/wasm'), {recursive: true});
console.log('built dist/');

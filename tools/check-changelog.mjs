#!/usr/bin/env node
/**
 * On a pull request: a change to the stable public interface (api/sdk, analytics,
 * strategies reports) must come with a CHANGELOG.md change in the same pull request.
 * Usage: node tools/check-changelog.mjs <base ref>
 */
import {execFileSync} from 'node:child_process';

const base = process.argv[2];
if (!base) { console.log('no base ref: not a pull request, nothing to check'); process.exit(0); }
const changed = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`]).toString().split('\n').filter(Boolean);
const api = changed.filter(path => /^api\/(sdk|analytics|strategies)\.api\.md$/.test(path));
if (api.length && !changed.includes('CHANGELOG.md')) {
  console.error(`The public interface changed (${api.join(', ')}) but CHANGELOG.md did not. Add a line under "Unreleased" saying what an integrator has to do (docs/stability.md).`);
  process.exit(1);
}
console.log(api.length ? 'public interface changed, with a changelog entry' : 'public interface unchanged');

import { execFileSync } from 'node:child_process';
import { persistChangelog } from './publish-changelog.mjs';

const snapshots = process.argv.slice(2).map(ref =>
  execFileSync('git', ['show', ref + ':CHANGELOG.md'], { encoding: 'utf8' }));
process.stdout.write(persistChangelog(...snapshots));

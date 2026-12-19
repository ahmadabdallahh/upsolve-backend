const { execFileSync } = require('node:child_process');
const { cpSync, mkdirSync, rmSync } = require('node:fs');
const { resolve } = require('node:path');

const root = resolve(__dirname, '..');
const tsc = require.resolve('typescript/lib/tsc.js');

execFileSync(process.execPath, [tsc, '-p', 'tsconfig.build.json'], {
    cwd: root,
    stdio: 'inherit',
});

const source = resolve(root, 'src/database/migrations');
const target = resolve(root, 'dist/database/migrations');
rmSync(target, { recursive: true, force: true });
mkdirSync(resolve(root, 'dist/database'), { recursive: true });
cpSync(source, target, { recursive: true });

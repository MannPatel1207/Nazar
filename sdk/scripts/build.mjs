// Builds every SDK package: minified ESM + CJS bundles (core and packages/shared inlined, zero
// runtime dependencies) and .d.ts files (tsc --emitDeclarationOnly). Prints bundle sizes.
// Usage: node scripts/build.mjs

import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, readdirSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const packages = [
  { dir: 'core', platform: 'neutral', external: [] },
  { dir: 'browser', platform: 'browser', external: [] },
  { dir: 'react-native', platform: 'neutral', external: ['react', 'react-native', 'promise/*'] },
  { dir: 'node', platform: 'node', external: ['node:*'] }
];

function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
const sizes = [];

for (const pkg of packages) {
  const pdir = join(root, pkg.dir);
  const dist = join(pdir, 'dist');
  rmSync(dist, { recursive: true, force: true });
  const common = {
    entryPoints: [join(pdir, 'src', 'index.ts')],
    bundle: true,
    minify: true,
    sourcemap: true,
    target: pkg.platform === 'node' ? 'node18' : 'es2019',
    platform: pkg.platform,
    external: pkg.external,
    legalComments: 'none',
    logLevel: 'warning'
  };
  await build({ ...common, format: 'esm', outfile: join(dist, 'index.mjs') });
  await build({ ...common, format: 'cjs', outfile: join(dist, 'index.cjs') });

  // Declarations, then point relative .ts specifiers at the emitted .d.ts files.
  execFileSync(process.execPath, [tsc, '-p', join(pdir, 'tsconfig.build.json')], { stdio: 'inherit' });
  for (const f of walk(join(dist, 'types'))) {
    if (!f.endsWith('.d.ts')) continue;
    const src = readFileSync(f, 'utf8');
    const out = src.replace(/((?:from\s+|import\()\s*['"])(\.{1,2}\/[^'"]+?)\.ts(['"])/g, '$1$2.js$3');
    if (out !== src) writeFileSync(f, out);
  }
  const hasDefault = /export default /.test(readFileSync(join(pdir, 'src', 'index.ts'), 'utf8'));
  const entry = `./types/sdk/${pkg.dir}/src/index.js`;
  writeFileSync(join(dist, 'index.d.ts'), `export * from '${entry}';\n${hasDefault ? `export { default } from '${entry}';\n` : ''}`);
  writeFileSync(join(dist, 'index.d.cts'), readFileSync(join(dist, 'index.d.ts')));

  const esm = readFileSync(join(dist, 'index.mjs'));
  sizes.push({ pkg: pkg.dir, minified: esm.byteLength, gzip: gzipSync(esm, { level: 9 }).byteLength });
}

console.log('\nBundle sizes (ESM, minified):');
for (const s of sizes) console.log(`  ${s.pkg.padEnd(13)} ${(s.minified / 1024).toFixed(1).padStart(6)} KB min   ${(s.gzip / 1024).toFixed(1).padStart(5)} KB gzip`);

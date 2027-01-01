import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'

const LOCAL = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)['"](\.\.?\/[^'"]+)['"]/gm
// What esbuild tries for a specifier without an extension: Wrangler bundles the server with it.
const EXTENSIONS = ['', '.ts', '.js', '.json', '/index.ts', '/index.js']
// host/ilson-managed.mjs holds programs that run in the separately pinned Ilson installation. Their imports resolve there.
const EMBEDDED = /^const (?:ipc|redrain|piHost) = `[^`]*`/gm

/** The files under root that these entries reach through relative imports, type-only ones too, themselves included. */
export function modules(root, entries) {
  const found = new Set(entries)
  for (const file of found) {
    const path = join(root, file)
    if (!existsSync(path)) throw new Error('Missing module: ' + file)
    if (!/\.m?[jt]s$/.test(file)) continue
    for (const [, spec] of readFileSync(path, 'utf8').replace(EMBEDDED, '').matchAll(LOCAL)) {
      const base = posix.normalize(posix.join(posix.dirname(file), spec))
      const target = EXTENSIONS.map(end => base + end).find(name => lstatSync(join(root, name), { throwIfNoEntry: false })?.isFile())
      if (!target) throw new Error('Unresolved import: ' + spec + ' (imported by ' + file + ')')
      if (target.startsWith('../') || /(?:^|\/)test\//.test(target)) throw new Error('Import outside the product: ' + target + ' (imported by ' + file + ')')
      found.add(target)
    }
  }
  return found
}

// Run against a clean Windows npm ci. Never glob the checkout or copy node_modules wholesale.
// node packaging/payload.mjs <list> writes the list. Importing the module computes it, after
// placing the Visual C++ runtime beside workerd.exe.
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkInstructions } from './instructions.mjs'
import { modules } from './modules.mjs'
import { placeVcRuntime } from './vc-runtime.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
// Programs that are started, imported by name at run time or bundled by Wrangler. What they import comes along by itself.
const files = modules(root, [
  'madang.mjs', 'install-skill.mjs', 'console-admin.mjs', 'console-review.mjs', 'server.mjs', 'src/index.ts',
  'host/main.mjs', 'host/cloud-landing.mjs', 'host/pi-approval.mjs', 'host/ilson-managed-guard.mjs', 'host/ui/shell.js',
])
for (const file of [
  'LICENSE', 'package.json', 'wrangler.jsonc',
  'licenses/README.md', 'licenses/node-' + process.version + '.txt',
  'licenses/cloudflare.txt', 'licenses/tr46.txt', 'licenses/undici-types.txt',
  'skills/madang/SKILL.md', 'host/instructions.json',
  'host/ui/index.html', 'host/ui/local.js', 'host/ui/errors.js', 'host/ui/setup.css', 'host/ui/cloud-done.html',
]) files.add(file)

// The skill is bundled as source. Only an explicit per-host install enables discovery.
for (const stem of ['README','START-HERE','INSTALL-AGENT','skills/README']) {
  files.add(stem+'.md')
  files.add(stem+'.ko.md')
}
for (const name of readdirSync(join(root, 'docs'))) {
  if (name === 'images') continue
  if (!/^[a-z-]+(?:\.ko)?\.md$/.test(name)) throw new Error('Unexpected manual page: '+name)
  files.add('docs/'+name)
}
// Pictures the README shows.
for (const name of readdirSync(join(root, 'docs/images'))) {
  if (!/^[a-z-]+\.(?:svg|webp)$/.test(name)) throw new Error('Unexpected picture: '+name)
  files.add('docs/images/'+name)
}
for (const name of readdirSync(join(root, 'skills/madang/references'))) {
  if (!/^[a-z-]+\.md$/.test(name)) throw new Error('Unexpected skill file: '+name)
  files.add('skills/madang/references/'+name)
}
const json = path => JSON.parse(readFileSync(join(root, path), 'utf8'))
checkInstructions(json('host/instructions.json'))
const { packages } = json('package-lock.json')
const visited = new Set()
function collect(dir) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const name = entry.name
    const path = dir + '/' + name
    // The DEX "tests" API is imported by the Cloudflare client at startup.
    if (path !== 'node_modules/cloudflare/resources/zero-trust/dex/tests' &&
        /^(?:\.|node_modules$|tests?$|__tests__$|examples?$|docs?$|benchmarks?$)/i.test(name)) continue
    if (entry.isSymbolicLink()) throw new Error('Unexpected link: ' + path)
    if (entry.isDirectory()) {
      collect(path)
    } else if (entry.isFile() && (
      /^(?:license|licence|notice|copyright)(?:notice)?(?:\.(?:md|txt))?$/i.test(name) ||
      /\.(?:[cm]?js|wasm|node|dll|exe|capnp|html|css|svg|pdl|bnf)$/i.test(name) ||
      /^(?:package|versions|browser_protocol|js_protocol|db|mappingTable|config-schema)\.json$/.test(name) ||
      /^node_modules\/wrangler\/templates\/.+\.ts$/.test(path) ||
      /^node_modules\/(esbuild|workerd)\/bin\/\1$/.test(path)
    )) {
      // Cloudflare's SDK includes resources named secrets.js and credentials.mjs.
      if (/(?:^|\.)(?:test|spec|local)\./i.test(name)) continue
      files.add(path)
    }
  }
}

// Follow npm's nearest installed package, including the nested versions used by Wrangler.
function dependency(parent, name, optional = false) {
  // Miniflare loads sharp only for Cloudflare Images transforms. Madang uses
  // neither Images nor cf.image, so don't redistribute sharp or libvips.
  if (parent === 'node_modules/miniflare' && name === 'sharp') return
  let dir = parent
  while (true) {
    const path = posix.join(dir, 'node_modules', name)
    const pkg = packages[path]
    if (pkg && existsSync(join(root, path))) {
      if (visited.has(path)) return
      visited.add(path)
      if (!pkg.integrity || pkg.link || json(path + '/package.json').version !== pkg.version)
        throw new Error('Run npm ci before packaging: ' + path)
      collect(path)
      for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies }))
        dependency(path, dep, !!(pkg.optionalDependencies?.[dep] || pkg.peerDependenciesMeta?.[dep]?.optional))
      return
    }
    if (!dir) break
    dir = dir.split('/node_modules/').slice(0, -1).join('/node_modules/')
  }
  if (!optional) throw new Error('Missing dependency: ' + name + ' for ' + parent)
}

const vcRuntime = placeVcRuntime(root)
for (const name of ['@cloudflare/workers-oauth-provider', '@modelcontextprotocol/server',
  '@simplewebauthn/server', 'esbuild', 'miniflare', 'zod', 'wrangler', 'ws']) dependency('', name)
for (const path of ['node_modules/@esbuild/win32-' + process.arch + '/esbuild.exe',
  'node_modules/@cloudflare/workerd-windows-64/bin/workerd.exe', ...vcRuntime,
  'node_modules/wrangler/bin/wrangler.js', 'node_modules/wrangler/wrangler-dist/cli.js'])
  if (!files.has(path)) throw new Error('Missing Windows runtime: ' + path)

const checked = new Set()
for (const file of files) {
  if (file.includes('\\') || file.split('/').some(part => !part || part.startsWith('.')))
    throw new Error('Unsafe path: ' + file)
  for (let path = file; path !== '.' && !checked.has(path); path = dirname(path)) {
    const stat = lstatSync(join(root, path))
    if (stat.isSymbolicLink() || (path === file && !stat.isFile())) throw new Error('Invalid path: ' + path)
    checked.add(path)
  }
}
// The sorted payload list. packaging/portable.mjs compares a built archive with it.
export const payload = [...files].sort()
if (import.meta.main) writeFileSync(process.argv[2], payload.join('\n'))

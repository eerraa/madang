// Loaded before Ilson's entry point. Verify the bytes that Node will compile,
// including transitive and dynamic imports. A resolver falling back to another
// installation or a global package is not an approved dependency.
import {registerHooks} from 'node:module'
import {createHash} from 'node:crypto'
import {existsSync, readFileSync, realpathSync} from 'node:fs'
import {dirname, join, relative, sep} from 'node:path'
import {fileURLToPath} from 'node:url'

const hash = b => createHash('sha256').update(b).digest('hex')
const fail = () => { throw Error('installation_changed') }
const raw = readFileSync(process.env.MADANG_PINS)
if (hash(raw) !== process.env.MADANG_PINS_DIGEST) fail()
delete process.env.MADANG_PINS
delete process.env.MADANG_PINS_DIGEST
const {root, files} = JSON.parse(raw)
const key = path => relative(root,path).split(sep).join('/')
const checked = new Set()
registerHooks({
  load(url, context, next) {
    if (url.startsWith('node:')) return next(url,context)
    if (!url.startsWith('file:')) fail()
    const path = fileURLToPath(url)
    const name = key(path)
    if (!Object.hasOwn(files,name) || relative(path,realpathSync.native(path))) fail()
    for (let p = dirname(path); !checked.has(p); p = dirname(p)) {
      const pkg = join(p,'package.json')
      if ((existsSync(pkg) ? hash(readFileSync(pkg)) : undefined) !== files[key(pkg)]) fail()
      checked.add(p)
      if (p === root) break
      if (p === dirname(p)) fail()
    }
    const loaded = next(url,context)
    if (loaded.source == null || hash(loaded.source) !== files[name]) fail()
    return loaded
  },
})

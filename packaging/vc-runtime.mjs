// workerd.exe needs the Visual C++ runtime, which a new Windows does not have. Put
// Microsoft's redistributable files beside it, where Windows looks first, so that
// the package works without another installation.
import { copyFileSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const NAMES = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']
const list = dir => { try { return readdirSync(dir) } catch { return [] } }

export function placeVcRuntime(root) {
  const target = join(root, 'node_modules/@cloudflare/workerd-windows-64/bin')
  const found = []
  for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
    if (!base) continue
    const vs = join(base, 'Microsoft Visual Studio')
    for (const year of list(vs)) for (const edition of list(join(vs, year))) {
      const redist = join(vs, year, edition, 'VC/Redist/MSVC')
      for (const version of list(redist)) for (const crt of list(join(redist, version, 'x64')))
        if (/^Microsoft\.VC\d+\.CRT$/.test(crt)) found.push([version, join(redist, version, 'x64', crt)])
    }
  }
  const newest = found.sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })).at(-1)
  if (!newest) throw new Error('Install Visual Studio or its Build Tools with C++ before packaging: the Visual C++ redistributable files are missing.')
  for (const name of NAMES) {
    const from = join(newest[1], name), to = join(target, name)
    let same = false
    try { same = readFileSync(from).equals(readFileSync(to)) } catch {}
    if (!same) copyFileSync(from, to)
  }
  return NAMES.map(name => 'node_modules/@cloudflare/workerd-windows-64/bin/' + name)
}

// Explicit Pi extension for agent mode only. Pi's --approve controls project
// trust at startup, not tool permissions. Never load a project's extensions.
import {lstat, realpath} from 'node:fs/promises'
import {isAbsolute, join, resolve, sep} from 'node:path'

function projectPath(raw, root) {
  if (typeof raw !== 'string' || /[\x00-\x1f\u00a0\u2000-\u200a\u202f\u205f\u3000]/.test(raw)) return
  // Pi strips one leading @. Leave home, URL and Windows shell aliases
  // for approval rather than guessing which path a CLI version will use.
  const name = raw.replace(/^@/, '')
  if (!name || /^(?:~(?:[/\\]|$)|file:)/i.test(name)) return
  if (process.platform === 'win32') {
    if (/^[/\\]|^[a-z]:(?![/\\])/i.test(name)) return
    const parts = name.replace(/^[a-z]:/i,'').split(/[/\\]/)
    if (parts.some(part => part !== '.' && part !== '..' &&
      (/[. ]$|[<>:"|?*]/.test(part) || /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(part)))) return
  }
  const target = resolve(root,name)
  const prefix = root.endsWith(sep) ? root : root + sep
  if (target !== root && target.startsWith(prefix)) return target.slice(prefix.length).split(sep)
}

// A tool hook can check the current path, but cannot sandbox the later I/O.
// Walk from the launch folder so even an intermediate link needs confirmation.
async function localEdit(pi, root, event, ctx) {
  const name = event.toolName
  if (ctx.cwd !== root || process.cwd() !== root || !isAbsolute(root)) return false
  const parts = projectPath(event.input?.path,root)
  if (!parts) return false
  const tools = pi.getAllTools?.().filter(t => t.name === name)
  const source = tools?.length === 1 && tools[0].sourceInfo
  if (source?.source !== 'builtin' || !['builtin:'+name,'<builtin:'+name+'>'].includes(source.path)) return false
  if (await realpath(root) !== root) return false
  let path = root
  for (const [i,part] of parts.entries()) {
    path = join(path,part)
    let info
    try { info = await lstat(path) }
    catch (err) {
      // write creates missing parents. A dangling link has its own lstat.
      return name === 'write' && err.code === 'ENOENT'
    }
    if (info.isSymbolicLink() || await realpath(path) !== path) return false
    if (i === parts.length - 1) return info.isFile() && info.nlink === 1
    if (!info.isDirectory()) return false
  }
  return false
}

export default function register(pi) {
  const root = process.cwd()
  pi.on('tool_call', async (event, ctx) => {
    if (['read','grep','find','ls'].includes(event.toolName)) return
    try {
      if ((event.toolName === 'write' || event.toolName === 'edit') &&
          await localEdit(pi,root,event,ctx).catch(()=>false)) return
      if (['write','edit','bash'].includes(event.toolName) && ctx.hasUI) {
        const detail = JSON.stringify({tool:event.toolName,input:event.input},null,2)
        if (await ctx.ui.confirm('Madang Pi',detail) === true) return
      }
    } catch { /* Errors in the approval channel must not let the tool run. */ }
    return {block:true,reason:'This tool call was not approved.'}
  })
  // The Host checks the extension loaded before sending a prompt.
  pi.registerCommand('madang-approval-v1',{description:'Madang one-time tool approval',handler:async()=>{}})
}

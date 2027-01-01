// Owner-only enrollment. No path or selection comes from sync or the display inventory.
import {existsSync, mkdirSync} from 'node:fs'
import {homedir} from 'node:os'
import {join, resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {z} from 'zod'
import {saveJSON} from './platform.mjs'
import {inspectInstallation, localRunner} from './ilson-managed.mjs'
import {digest, ensure, issue, publicSpec, ref, sha256, target, verifyMode} from './work-contract.mjs'
import {directory, inside, logicalPath, readRegular} from './work-copy.mjs'

const text = z.string().refine(s => s.isWellFormed() && !s.includes('\0'))
const paths = z.array(text).max(16).refine(items => {
  try { return new Set(items.map(p => logicalPath(p).toUpperCase())).size === items.length }
  catch { return false }
})
const plan = build => {
  const fields = {cwd:text.default('.'), track:paths.min(1), produces:build ? paths.min(1) : paths.default([]),
    timeoutSeconds:z.number().positive().default(600), ...(build && {artifacts:paths.optional()})}
  return z.union([z.strictObject({...fields, program:text.min(1), args:z.array(text).default([])}),
    z.strictObject({...fields, shell:z.enum(['powershell','bash']), script:text.min(1)})])
}
const source = z.strictObject({root:text, files:z.array(text).min(1).max(256)})
const agent = z.string().regex(/^[a-z0-9-]{1,40}$/)
const grant = z.strictObject({
  label:z.string().trim().min(1).max(100).regex(/^[^\/\\\p{Cc}\p{Cf}]+$/u),
  connection:z.uuid(), workerAgent:agent, mode:z.enum(['mcp','pi_bridge']), verifyMode,
  bridge:z.strictObject({
    providerId:text.min(1), modelId:text.regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/),
    effort:z.enum(['low','medium','high','xhigh','max','ultra','persistent']),
    exchanges:z.array(z.strictObject({connection:z.uuid(),agent,root:text})).min(1).max(32),
  }).optional(),
  verifierConnection:z.uuid().optional(), verifierAgent:agent.optional(), source:source.optional(),
  requiredCheckIds:z.array(ref).default([]), runOptional:z.boolean().default(false),
  checks:z.array(z.strictObject({checkId:ref, check:plan(false), build:plan(true).nullable().default(null)})).default([]),
})
const settings = z.strictObject({
  enabled:z.literal(true), origin:text, hostId:text, installation:text.optional(), executable:text.optional(),
  grants:z.array(grant), retentionDays:z.int().min(1).max(30).default(7),
  copies:z.array(z.strictObject({...target, deadlineAt:z.int().positive(), source})).default([]),
  approvals:z.array(z.strictObject({...target, previousAttemptId:target.attemptId, decisionRef:ref,
    terminationConfirmed:z.boolean(), authorityIsolated:z.literal(true), externalEffectsResolved:z.literal(true)})).default([]),
})
const json = file => JSON.parse(readRegular(file, 4*1024*1024))
const ilsonHome = () => resolve(process.env.ILSON_HOME || join(homedir(),'.ilson'))

function pinSource(src, privateDirs) {
  const identity = directory(src.root)
  ensure(!privateDirs.some(p => inside(p, src.root) || inside(src.root,p)))
  ensure(new Set(src.files.map(p => logicalPath(p).toUpperCase())).size === src.files.length)
  return {...src,identity}
}

export function registration(config) {
  const specs = new Map()
  for (const {spec} of config.grants) if (spec) {
    const existing = specs.get(spec.specRef)
    ensure(!existing || digest(existing) === digest(spec))
    specs.set(spec.specRef,spec)
  }
  return {v:1, grants:config.grants.map(({grantRef,label}) => ({grantRef,label})),
    specs:[...specs.values()]}
}

export function workFolder(namespace,config) {
  return join(namespace,'work',config.owner ? sha256(config.owner).slice(0,24) : '')
}

// Project only identifiers needed for an owner to reconcile a pending decision.
// Never print the private requests or local verification plan from the journal.
function pendingWork(dir) {
  const {origin,hostId,token} = json(join(dir,'host.json'))
  const namespace = join(dir,'rooms',sha256(origin+' '+hostId).slice(0,24))
  const base = workFolder(namespace,{owner:digest([origin,hostId,token])})
  const file = join(base,'journal.sqlite')
  if (!existsSync(file)) return []
  directory(base)
  const db = new DatabaseSync(file,{readOnly:true})
  try {
    return db.prepare('SELECT data FROM runs').all().flatMap(row => {
      const run = JSON.parse(row.data)
      if (run.settled && !run.lock) return []
      return [{runId:run.runId,attemptId:run.attemptId,prior:run.priorNeeded,
        queryId:run.lock?.queryId,settlementPending:!!run.lock?.settlementPending,
        submissionId:run.current,copyProblem:run.copies.find(c => c.problem)?.problem,closed:!!run.closed}]
    })
  } finally { db.close() }
}

function generation(rows, connection, agent) {
  const item = rows.find(r => r.connection === connection && r.agent === agent)
  ensure(item?.live === true && item.supported === true && /^grant:\d+$/.test(item.generation))
  return item.generation
}

export function createRegistration(input, entries, previous, privateDirs) {
  const cfg = settings.parse(input)
  const copies = cfg.copies.map(c => ({...c,source:pinSource(c.source,privateDirs)}))
  ensure(new Set(copies.map(c => c.attemptId)).size === copies.length)
  // A replacement receives a fresh worker grant but must keep the public
  // verification proof pinned to the original source, verifier and plan.
  const specKey = g => digest([g.verifierConnection,g.verifierAgent,g.verifierGeneration,g.source,
    publicSpec('spec','verifier',g.checks,g.requiredCheckIds)])
  const known = new Map()
  for (const g of previous?.grants ?? []) if (g.spec) known.set(specKey(g),g)
  const exchangeRoots = [], exchangeKeys = new Set()
  const grants = cfg.grants.map(item => {
    const g = {...item, generation:generation(entries.workers,item.connection,item.workerAgent)}
    if (g.source) g.source = pinSource(g.source,privateDirs)
    if (g.bridge) {
      ensure(g.mode === 'pi_bridge' && g.source)
      const exchanges = g.bridge.exchanges.map(box => {
        ensure(!cfg.grants.some(x => [x.connection,x.verifierConnection].includes(box.connection)))
        const exchangeKey = box.connection+'/'+box.agent
        ensure(!exchangeKeys.has(exchangeKey))
        exchangeKeys.add(exchangeKey)
        const roots = [...privateDirs,...exchangeRoots,...copies.map(c => c.source.root),
          ...cfg.grants.flatMap(x => x.source ? [x.source.root] : [])]
        ensure(!roots.some(p => inside(p,box.root) || inside(box.root,p)))
        exchangeRoots.push(box.root)
        const identity = directory(box.root)
        // A consumed box no longer appears in host-registration. Retain its
        // original pin for an unchanged slot, never infer a replacement.
        const prior = previous?.grants.find(x => x.connection === g.connection && x.workerAgent === g.workerAgent &&
          x.generation === g.generation)?.bridge?.exchanges.find(x => x.connection === box.connection &&
          x.agent === box.agent && x.root === box.root && x.identity === identity)
        if (prior && !entries.workers.some(x => x.connection === box.connection && x.agent === box.agent)) return prior
        return {...box,identity,generation:generation(entries.workers,box.connection,box.agent)}
      })
      g.bridge = {...g.bridge,exchanges}
    }
    ensure(g.verifyMode === 'none' ? !g.checks.length && !g.verifierConnection && !g.verifierAgent :
      g.source && g.checks.length && g.verifierConnection !== g.connection && g.verifierAgent)
    ensure((g.verifyMode === 'required') === !!g.requiredCheckIds.length)
    if (g.verifyMode !== 'none')
      g.verifierGeneration = generation(entries.verifiers,g.verifierConnection,g.verifierAgent)
    const key = digest(g)
    const old = previous?.grants.find(other => other.key === key)
    const grantRef = old?.grantRef ?? issue('g')
    const grantGenerationDigest = digest({grantRef,grantGeneration:g.generation})
    if (!g.checks.length) return {...g,key,grantRef,grantGenerationDigest}
    const identity = specKey(g)
    const shared = old ?? known.get(identity)
    const verifierRef = shared?.verifierRef ?? issue('v')
    const spec = publicSpec(shared?.spec.specRef ?? issue('s'),verifierRef,g.checks,g.requiredCheckIds)
    known.set(identity,{verifierRef,spec})
    return {...g,key,grantRef,grantGenerationDigest,verifierRef,spec,specHash:digest(spec)}
  })
  ensure(new Set(grants.map(g => g.key)).size === grants.length)
  const config = {...cfg, grants, copies}
  ensure(Buffer.byteLength(JSON.stringify(registration(config))) <= 60*1024)
  return config
}

export async function enroll(dir, data) {
  directory(dir)
  const {origin,hostId,token} = json(join(dir,'host.json'))
  const state = join(dir,'rooms')
  mkdirSync(state,{recursive:true,mode:0o700})
  directory(state)
  const file = join(state,'managed-host.json')
  const old = existsSync(file) ? json(file) : undefined
  if (data.enabled === false) {
    saveJSON(file,{...old,enabled:false})
    return {enabled:false}
  }
  const cfg = settings.parse(data)
  ensure(cfg.origin === origin && cfg.hostId === hostId)
  const owner = digest([origin,hostId,token])
  let entries, pins
  if (cfg.grants.length) {
    const inspected = inspectInstallation(cfg.installation,cfg.executable)
    const pinFile = join(state,'managed-pins-'+digest(inspected)+'.json')
    saveJSON(pinFile,inspected)
    pins = {file:pinFile, hash:sha256(readRegular(pinFile,64*1024*1024)), home:ilsonHome()}
    const call = localRunner(pinFile,pins.hash)
    entries = await call('registration')
    const copyRoot = workFolder(join(state,sha256(origin+' '+hostId).slice(0,24)),{owner})
    mkdirSync(copyRoot,{recursive:true,mode:0o700})
    directory(copyRoot)
    for (const {connection,workerAgent,verifierConnection,verifierAgent,verifyMode} of cfg.grants) {
      if (verifyMode === 'none') continue
      const inspection = await call('inspect',{connection,workerAgent,verifierConnection,verifierAgent,copyRoot})
      ensure(inspection.activated && inspection.workerLive &&
        inspection.generation === generation(entries.workers,connection,workerAgent) &&
        inspection.verifierGeneration === generation(entries.verifiers,verifierConnection,verifierAgent))
    }
  }
  const config = createRegistration(cfg, entries, old?.owner === owner ? old : undefined,
    [dir,ilsonHome(),...(cfg.installation ? [cfg.installation] : [])])
  saveJSON(file,{...config,owner,pins})
  return registration(config)
}

export function openRegistration(file, host, signal) {
  const config = json(file)
  if (config.enabled !== true || config.owner !== digest([host.origin,host.hostId,host.token])) return
  const {pins} = config
  ensure(!config.grants.length || pins?.home === ilsonHome())
  const call = pins && localRunner(pins.file,pins.hash,signal)
  return {config,call}
}

if (import.meta.main) {
  try {
    if (process.argv[3] === 'status') {
      console.log(JSON.stringify(pendingWork(resolve(process.argv[2]))))
    } else {
      let data = ''
      process.stdin.setEncoding('utf8')
      for await (const chunk of process.stdin) {
        data += chunk
        ensure(data.length <= 1048576)
      }
      console.log(JSON.stringify(await enroll(resolve(process.argv[2]),JSON.parse(data.replace(/^\uFEFF/,'')))))
    }
  } catch {
    console.error('Managed host enrollment failed. Check local settings, installation and live grants.')
    process.exitCode = 1
  }
}

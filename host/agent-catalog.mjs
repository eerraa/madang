// What this PC tells of its agents: their models and effort levels, from the owner's settings and from what each CLI answers.

const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/
const effortOrder = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']

function summarize(provider, api, found, userProviders) {
  const {id, name, host, model, effort} = provider
  const available = Boolean(provider.enabled && api.providerAvailable(provider))
  const overrides = provider.modelEfforts ?? {}
  const models = [...new Set([model, ...provider.models, ...Object.keys(overrides), ...(found?.models ?? [])])]
    .filter(x => typeof x === 'string' && modelPattern.test(x)).slice(0, 64)
  const supported = new Set(found?.efforts ?? api.providerEfforts?.(host) ?? [])
  supported.add(effort)
  const efforts = effortOrder.filter(level => supported.has(level))
  // Project only model IDs and allowed levels. Never send provider settings or home paths.
  const levels = {...found?.modelEfforts, ...overrides}
  const modelEfforts = Object.fromEntries(models.filter(m => Object.hasOwn(levels, m))
    .map(m => [m, efforts.filter(e => levels[m].includes(e))]))
  const defaultModel = models.includes(found?.defaultModel) ? found.defaultModel : undefined
  const fork = (host === 'codex' && userProviders) || host === 'claude'
  return {id, name, host, model, effort, models, efforts, available, modelEfforts, defaultModel, fork}
}

/** changed() is called when a CLI has told something new; signal ends the lookups. */
export function agentCatalog(instances, api, {userProviders, signal, changed}) {
  const modelLists = new Map()
  let loading = false
  const summaries = () => [...instances.values()].map(p => summarize(p, api, modelLists.get(p.id), userProviders))

  // Advertise manual choices immediately. CLI discovery can take seconds,
  // so it must not block registration, cancellation or an ordinary heartbeat.
  async function loadMissing(summaries) {
    const missing = summaries.filter(p => p.available && !modelLists.has(p.id))
    if (!missing.length || loading || signal.aborted) return
    loading = true
    try {
      await Promise.all(missing.map(async ({id}) => {
        let result
        try { result = await api.listModels(instances.get(id), {signal, userProviders}) }
        catch { result = null }
        if (!modelLists.has(id)) modelLists.set(id, result)
      }))
    } finally {
      loading = false
      if (!signal.aborted) changed()
    }
  }

  // A successful settings-page probe can repair a failed startup lookup.
  // Never publish an unsaved home, command, manual override or private argument.
  function discovered(probe, useSettings, result) {
    const current = instances.get(probe.id)
    if (!current?.enabled || current.manualOnly || !result.discovered || signal.aborted ||
        useSettings !== userProviders || probe.model || probe.models.length || Object.keys(probe.modelEfforts).length ||
        current.host !== probe.host || current.home !== probe.home || current.executable !== probe.executable ||
        JSON.stringify(current.args) !== JSON.stringify(probe.args)) return
    modelLists.set(probe.id, result)
    changed()
  }
  return {summaries, loadMissing, discovered}
}

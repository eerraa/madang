/** What a PC published about one of its programs, as far as the choice of a model needs it. */
type Offer = { model: string; defaultModel?: string; efforts: readonly string[]; modelEfforts?: Record<string, readonly string[]> };

/** Whether this model can be run at this level. Without levels of its own it takes those of its provider. An explicit empty
 * array means the CLI alone chooses the level for this model. */
export function supportsEffort(p: Offer, selected: string, level: string) {
  if (!level) return true;
  const m = selected || p.model || p.defaultModel || '';
  return (p.modelEfforts && Object.hasOwn(p.modelEfforts, m) ? p.modelEfforts[m] : p.efforts).includes(level);
}

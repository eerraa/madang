// Shared by the Worker, its Durable Object and the local Node host.
export const LABEL = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const RESERVED_LABELS = new Set(['pc', 'all', 'cloud', 'local', 'room']);
// In the order a new connection is offered them: the first free number, and the bare name only when every number is taken.
export const DEFAULT_DOTS = [...Array.from({ length: 99 }, (_, i) => `dot${i + 1}`), 'dot'];
/** For a sentence that names the labels: all of a few, else the first and the last of them. */
export const labelNames = (labels: readonly string[]) =>
  (labels.length > 16 ? [...labels.slice(0, 2), '…', ...labels.slice(-2)] : labels).join(', ');

export function dotLabels(value?: string): string[] {
  if (value === undefined || value === '') return DEFAULT_DOTS;
  const labels = typeof value === 'string' ? value.split(',').map(label => label.trim()) : [];
  if (!labels.length || labels.length > 100 || new Set(labels).size !== labels.length ||
      labels.some(label => !LABEL.test(label) || RESERVED_LABELS.has(label)))
    throw new Error('DOT_LABELS must contain 1 to 100 distinct agent labels, excluding pc, all, cloud, local and room');
  return labels;
}

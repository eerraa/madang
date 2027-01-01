// Explicit owner import of a completed PC harness audit. The input is a local
// assertion, not a signed attestation. Never forward replies, paths or raw logs.
export function reviewSummary(audit) {
  const invalid = () => { throw Error('Expected one completed PC harness audit for the accepted snapshot'); };
  const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  const {snapshot, planHash, round, state, decisions, current, checks} = audit ?? {};
  if (state !== 'ACCEPTED' || current?.phase !== state || !hash(snapshot) || !hash(planHash) ||
      current.snapshot !== snapshot || current.round !== round || !Number.isSafeInteger(round) || round < 0 ||
      !Array.isArray(decisions) || !Array.isArray(checks) || !checks.length) invalid();
  const accepted = decisions.filter(d => d?.verdict === 'ACCEPT');
  const decision = accepted[0];
  const record = decision?.record;
  if (accepted.length !== 1 || decision.snapshot !== snapshot || decision.round !== round ||
      record?.phase !== 'READY' || record.snapshot !== snapshot || record.round !== round ||
      !record.workers?.author?.keyId || !record.workers?.reviewer?.keyId ||
      record.workers.author.keyId === record.workers.reviewer.keyId ||
      !Array.isArray(record.checks) || record.checks.length !== checks.length) invalid();
  const name = 'review' + round + (record.reviewAttempt ? '-retry' + record.reviewAttempt : '');
  const peer = record.replies?.[name]?.data;
  if (peer?.verdict !== 'PASS' || peer.snapshot !== snapshot || !record.outbox?.[name]?.receipt?.id ||
      !Array.isArray(peer.findings) || !peer.findings.length || peer.findings.some(f => f?.verdict !== 'PASS')) invalid();
  const ids = new Set();
  let cases = 0;
  for (const check of record.checks) {
    if (!check || typeof check.checkId !== 'string' || !check.checkId || ids.has(check.checkId) ||
        check.snapshot !== snapshot || check.round !== round || check.verdict !== 'PASS' ||
        !Number.isSafeInteger(check.cases) || check.cases < 1 || !Array.isArray(check.evidence) ||
        check.evidence.length !== check.cases || check.evidence.some(e => e?.pass !== true) ||
        !checks.some(c => c?.checkId === check.checkId && c.cases === check.cases && c.verdict === 'PASS')) invalid();
    ids.add(check.checkId);
    cases += check.cases;
  }
  return {snapshot, planHash, round, checks:ids.size, cases};
}

export async function readReview(input) {
  if (input.isTTY) throw Error('Pipe the approved PC harness status --audit output to this command');
  let size = 0;
  const chunks = [];
  for await (const chunk of input) {
    size += chunk.length;
    if (size > 32 * 1024 * 1024) throw Error('Audit exceeds 32 MiB');
    chunks.push(chunk);
  }
  let audit;
  try { audit = JSON.parse(Buffer.concat(chunks).toString('utf8').trim()); }
  catch { throw Error('Expected a PC harness audit as JSON'); }
  return reviewSummary(audit);
}

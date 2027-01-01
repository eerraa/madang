// Delivery is asynchronous: an old grant lookup, signature or callback must
// not overrule the current subscription or delivery row. All requests stay
// inside the in-process clock fixture; the gates, not real delays, order them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {clocked} from './clock-fixture.mjs';

function gate() {
  let entered, release;
  const reached = new Promise(r => { entered = r; });
  const released = new Promise(r => { release = r; });
  return { release, async wait() { entered(); await released; },
    async before(completion) {
      await Promise.race([reached, completion.then(() => { throw new Error('Delivery finished before the expected gate'); })]);
    } };
}

async function queued(t) {
  const x = await clocked(t), dot = x.dot.dot;
  dot.mode = 'down';
  const worker = await x.spawn('Check the parser.');
  const event = 'evt_' + x.op(worker).control_id;
  const row = () => x.one('SELECT * FROM deliveries WHERE event_id=?', event);
  assert.equal(row().state, 'pending');
  const sub = () => x.one('SELECT * FROM subscriptions WHERE id=?', row().subscription_id);
  return { x, dot, event, row, sub, deliver: () => x.service().deliverEvent(row()) };
}

test('a missing old grant does not revoke a subscription renewed under another grant during the lookup', async t => {
  const {x, dot, row, sub, deliver} = await queued(t);
  const old = dot.grant, next = 'fixture-renewed';
  const kv = x.box.env.OAUTH_KV, get = kv.get.bind(kv), hold = gate();
  const original = sub(), grant = x.grants.get('grant:owner:' + old);
  assert(grant);
  // Begin delivery of the old subscription. The real grant reader is waiting
  // for KV while the same subscription is renewed.
  kv.get = async (key, ...args) => {
    if (key === 'grant:owner:' + old) await hold.wait();
    return get(key, ...args);
  };
  const first = deliver();
  try {
    await hold.before(first);
    x.grants.set('grant:owner:' + next, {...grant, id: next});
    x.grants.delete('grant:owner:' + old);
    const receipt = x.ok(await x.box.subscribe('cloud', next, {
      name: 'mail.received', arguments: {to: dot.label},
      delivery: {mode: 'webhook', url: original.url, secret: original.secret},
    }, dot.label));
    assert.equal(receipt.id, original.id);
  } finally {
    kv.get = get;
    hold.release();
    await first;
  }
  assert.equal(sub().grant_id, next);
  assert.equal(sub().state, 'active', 'the missing answer belonged to the old grant only');
  assert.equal(row().state, 'pending', 'the queued control survives renewal');
  assert.equal(x.signals.length, 0);
  dot.mode = 'up';
  await deliver();
  assert.equal(row().state, 'delivered');
  assert.equal(x.signals.length, 1, 'the renewed subscription receives the control once');
});

test('a subscription expiring during webhook signing cannot deliver at the exact deadline', async t => {
  const {x, row, sub, deliver} = await queued(t);
  const expires = x.now + 1;
  x.db.prepare('UPDATE subscriptions SET expires_at=? WHERE id=?').run(expires, sub().id);
  const hold = gate(), realSign = crypto.subtle.sign, now = Date.now;
  crypto.subtle.sign = async function (...args) {
    await hold.wait();
    return realSign.apply(this, args);
  };
  const sending = deliver();
  try {
    await hold.before(sending);
    Date.now = () => expires;
  } finally {
    hold.release();
    try { await sending; }
    finally { crypto.subtle.sign = realSign; Date.now = now; }
  }
  assert.equal(x.signals.length, 0, 'no fetch begins after the subscription has expired');
  assert.equal(row().state, 'dropped');
});

for (const response of [200, 503]) {
  test('a callback returning ' + response + ' after the owner stops it does not rewrite the cancelled delivery', async t => {
    const {x, row, sub, deliver} = await queued(t);
    const hold = gate(), fetch = globalThis.fetch;
    let posted = 0, cancelled;
    globalThis.fetch = async () => {
      posted++;
      await hold.wait();
      return new Response('', {status: response});
    };
    const sending = deliver();
    try {
      await hold.before(sending); // fetch is already in flight
      x.ok(await x.box.admin('subscription-stop', {subscriptionId: sub().id}));
      cancelled = row();
      assert.equal(cancelled.state, 'cancelled');
    } finally {
      hold.release();
      try { await sending; } finally { globalThis.fetch = fetch; }
    }
    assert.equal(posted, 1);
    assert.deepEqual(row(), cancelled, 'late response leaves the cancelled row, including attempts and timestamps, intact');
    assert.equal(sub().state, 'stopped');
  });
}

test('HTTP 413 ends this delivery instead of scheduling retries', async t => {
  const {x, dot, row, sub, deliver} = await queued(t);
  dot.mode = 413;
  await deliver();
  assert.deepEqual([row().state, row().last_status, row().attempt], ['rejected', 413, 0]);
  assert.equal(sub().state, 'active', 'the subscription is not stopped by a rejection');
  await deliver(); // a stale alarm snapshot cannot re-send it
  assert.equal(x.signals.length, 1);
});

test('the delivery deadline is inclusive, including numbered repeat events', async t => {
  const {x, row, event, deliver} = await queued(t);
  // Model a repeated signal of the same still-open control. It shares the
  // original deadline rather than acquiring extra time from its new ID.
  x.db.prepare('INSERT OR REPLACE INTO delivery_deadlines(event_id,expires) VALUES(?,?)').run(event, x.now);
  const again = event + '_2';
  x.db.prepare('INSERT INTO deliveries(subscription_id,event_id,body,attempt,next_at,state) VALUES(?,?,?,?,?,?)')
    .run(row().subscription_id, again, row().body, 0, x.now, 'pending');
  await deliver();
  await x.service().deliverEvent(x.one('SELECT * FROM deliveries WHERE event_id=?', again));
  assert.deepEqual(x.rows('SELECT state FROM deliveries WHERE event_id IN (?,?) ORDER BY event_id', event, again).map(r => r.state),
    ['cancelled', 'cancelled']);
  assert.equal(x.signals.length, 0);
});

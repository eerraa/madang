// Instrument only the disposable fixture bundle.
// The counters never log keys, arguments, headers or values. Optional query
// traces contain SQL templates only, never their bound arguments.
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';

function meter() {
  let counts, options = {};
  let cursors=[];
  function reset(next) {
    const old = counts;
    // The row count includes iteration after exec, including short-circuited cursors.
    for(const [query,cursor] of cursors) {
      old.rowsRead+=cursor.rowsRead;
      const entry=old.queries[query]??=[0,0,0];
      entry[0]+=cursor.rowsRead;
      entry[1]+=cursor.rowsWritten;
      entry[2]++;
    }
    cursors=[];
    counts = {list:0,read:0,write:0,delete:0,requests:0,rowsRead:0,rowsWritten:0,byTable:{},queries:{}};
    if (next) options = next;
    return old;
  }
  reset();
  function wrap(target, overrides) {
    return new Proxy(target, {get(t, k) {
      if (Object.hasOwn(overrides,k)) return overrides[k];
      const value = t[k];
      return typeof value === 'function' ? value.bind(t) : value;
    }});
  }
  function env(source) {
    const kv = source.OAUTH_KV;
    const read = method => async (key,...args) => {
      counts.read += Array.isArray(key) ? key.length : 1;
      const value = await kv[method](key,...args);
      if (typeof key === 'string' && key.startsWith('grant:owner:') && value?.metadata?.dot === options.faultDot) {
        if (options.fault === 'missing') return null;
        // KV may give the state before a write for up to a minute: here the approval, before its key was fetched.
        if (options.fault === 'pending') delete value.expiresAt;
        if (options.fault === 'unavailable') throw new Error('fixture read unavailable');
        if (options.fault === 'expired') value.expiresAt = Math.floor(Date.now()/1000);
        if (options.fault === 'binding') value.metadata.roleBinding = 'a'.repeat(64);
        if (options.fault === 'id') value.id = 'unrelated';
        if (options.fault === 'version') value.metadata.dotVersion = 'unrelated';
        if (options.fault === 'label') value.metadata.dot = 'dot2';
      }
      return value;
    };
    return {...source, OAUTH_KV:wrap(kv, {
      get:read('get'), getWithMetadata:read('getWithMetadata'),
      async list(...args) {
        counts.list++;
        if (options.listDown) throw new Error('fixture list exhausted');
        return kv.list(...args);
      },
      async put(...args) { counts.write++; return kv.put(...args); },
      async delete(...args) { counts.delete++; return kv.delete(...args); },
    })};
  }
  function context(ctx) {
    const {storage} = ctx, {sql} = storage;
    function execute(...args) {
      const cursor = sql.exec(...args);
      if(options.trace)cursors.push([String(args[0]).replace(/\s+/g,' ').trim(),cursor]);
      counts.rowsWritten += cursor.rowsWritten;
      if(cursor.rowsWritten) {
        const table=String(args[0]).match(/(?:INTO|UPDATE|DELETE FROM)\s+(\w+)/i)?.[1]??'other';
        counts.byTable[table]=(counts.byTable[table]??0)+cursor.rowsWritten;
      }
      return cursor;
    }
    const measured = wrap(sql, {exec(...args) {
      // SqlStorage reports only the final statement's cursor for a batch.
      // Measure each schema statement. Leave trigger bodies intact (they contain their own semicolons).
      if(options.ddl && args.length===1) {
        const parts=String(args[0]).split(/(CREATE (?:UNIQUE )?(?:TABLE|INDEX|VIEW) IF NOT EXISTS [^;]+;)/i);
        if(parts.length>1) {
          let cursor;
          for(const part of parts)if(part.replace(/--[^\n]*/g,'').trim())cursor=execute(part);
          return cursor;
        }
      }
      return execute(...args);
    }});
    return wrap(ctx, {storage:wrap(storage, {sql:measured})});
  }
  return {reset,env,context,request:()=>counts.requests++};
}

export function kvFixture({startup=false}={}) {
  const path = '/fixture-' + randomUUID();
  const wrapper = `
    const worker = (${meter.toString()})(), object = (${meter.toString()})();
    // Count incoming Worker requests separately from Mailbox RPCs; the probe itself is neither.
    let httpRequests = 0;
    export class Mailbox extends RealMailbox {
      constructor(ctx,env) {
        ${startup?`object.reset({trace:true,ddl:true});
        Object.defineProperty(ctx.storage,'sql',{value:object.context(ctx).storage.sql});`:''}
        super(ctx,object.env(env));
        ${startup?'':`this.service.ctx = object.context(ctx);
        this.service.sql = this.service.ctx.storage.sql;`}
      }
      async counters(options) {
        if (options?.evict) this.ctx.abort('fixture eviction');
        if (options?.alarm) await calls(this.service).runAlarm();
        if (options?.cleanup) calls(this.service).maybeCleanup(Date.now()+3600001);
        return object.reset(options);
      }
    }
    for (const name of Object.getOwnPropertyNames(RealMailbox.prototype)) {
      if (name !== 'constructor') Object.defineProperty(Mailbox.prototype,name,{
        value:function(...args){ object.request(); return RealMailbox.prototype[name].apply(this,args); }
      });
    }
    export default {async fetch(request,env,ctx) {
      if (new URL(request.url).pathname === ${JSON.stringify(path)}) {
        const options = await request.json();
        const box = env.MAILBOX.get(env.MAILBOX.idFromName('main'));
        if (options?.evict) {
          try { await box.counters(options); }
          catch (error) {
            if (error.message !== 'fixture eviction') throw error;
            return Response.json({evicted:true});
          }
          throw new Error('Mailbox survived eviction');
        }
        const doCounts = await box.counters(options);
        const counts = worker.reset(options);
        for (const key in doCounts) {
          if (typeof doCounts[key]==='number') counts[key] += doCounts[key];
          else counts[key]=doCounts[key];
        }
        counts.httpRequests = httpRequests;
        httpRequests = 0;
        return Response.json(counts);
      }
      httpRequests++;
      return realWorker.fetch(request,worker.env(env),ctx);
    }};
  `;
  const entry = `stdin: {resolveDir:repo,contents:'import realWorker,{Mailbox as RealMailbox} from ' +
    JSON.stringify(join(repo,config.main)) + ';import {calls} from ' + JSON.stringify(join(repo,'test/service-calls.ts')) + ${JSON.stringify(';'+wrapper)}}`;
  const preload = 'data:text/javascript,'+encodeURIComponent(`
    import {registerHooks} from 'node:module';
    registerHooks({
      load(url,ctx,next) {
        const loaded = next(url,ctx);
        if (!url.endsWith('/server.mjs')) return loaded;
        const before = 'entryPoints: [join(repo, config.main)]';
        const after = ${JSON.stringify(entry)};
        const source = String(loaded.source);
        if (!source.includes(before)) throw new Error('fixture entry point changed');
        return {...loaded, source:source.replace(before,()=>after)};
      }
    });
  `);
  const counts = async (f,options=null) => {
    const response=await fetch(f.base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(options)});
    assert.equal(response.status,200);
    return response.json();
  };
  const evict = async f => assert.equal((await counts(f,{evict:true})).evicted,true);
  return {preload,counts,evict};
}

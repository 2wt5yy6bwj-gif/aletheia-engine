import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { cpus, arch, platform, release } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import { composeWorker } from '../deploy/pages/worker-modules.mjs';

const root = new URL('../', import.meta.url);
const migrations = new URL('deploy/pages/migrations/', root);
const schemas = await Promise.all((await readdir(migrations)).filter(name => name.endsWith('.sql'))
  .sort().map(name => readFile(new URL(name, migrations), 'utf8')));
const vmGlobals = {
  URL, URLSearchParams, TextEncoder, TextDecoder, crypto, AbortSignal, Request, Response, console,
  fetch: async () => { throw new Error('Benchmarks permit only synthetic responses'); },
};
const context = vm.createContext({...vmGlobals});
const code = await composeWorker('collector');
vm.runInContext(code, context);
const api = vm.runInContext('({discoveryCandidate, discoveryDOI, curationParseXML, qualityTranslationAudit, v2ParseTranslations, v2PaidJSONImpl, v2Spend, v2Cost, opsCall, curationRun, v2Enabled})', context);

function ledger() {
  const sql = new DatabaseSync(':memory:');
  for (const migration of schemas) sql.exec(migration);
  const db = {
    first: async (statement, ...args) => sql.prepare(statement).get(...args),
    all: async (statement, ...args) => sql.prepare(statement).all(...args),
    run: async (statement, ...args) => ({ meta: { changes: Number(sql.prepare(statement).run(...args).changes) } }),
    stmt: (statement, ...args) => ({ statement, args }),
    async batch(statements) {
      sql.exec('BEGIN');
      try {
        const result = statements.map(({statement,args}) => {
          const prepared=sql.prepare(statement);
          if (!prepared.columns().length) return {results:[],meta:{changes:Number(prepared.run(...args).changes)}};
          const results=prepared.all(...args);
          const {changes}=sql.prepare('SELECT changes() AS changes').get();
          return {results,meta:{changes}};
        });
        sql.exec('COMMIT');
        return result;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { sql, db };
}

const measure = async (name, rows, run) => {
  const start = performance.now();
  const result = await run(rows);
  const elapsedMs = performance.now() - start;
  return { name, elapsedMs, throughputPerSecond: rows.length * 1000 / elapsedMs, ...result };
};
const ratio = (a, b) => b ? a / b : null;

function classification(rows, select, key) {
  let tp = 0, tn = 0, fp = 0, fn = 0, duplicates = 0;
  const observed = new Set();
  const raw = rows.map((row, index) => {
    const selected = select(row);
    const id = key(row);
    const duplicate = selected && observed.has(id);
    if (selected) observed.add(id);
    if (duplicate) duplicates++;
    if (row.expected) selected ? tp++ : fn++;
    else selected ? fp++ : tn++;
    return { index, id, expected: row.expected, selected, duplicate, category: row.category };
  });
  return {
    tp, tn, fp, fn, duplicates,
    precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn),
    f1: ratio(2 * tp, 2 * tp + fp + fn),
    accuracy: ratio(tp + tn, rows.length),
    acceptedRate: ratio(tp + fp, rows.length),
    duplicateRate: ratio(duplicates, tp + fp),
    falseAllowRate: ratio(fp, fp + tn), falseBlockRate: ratio(fn, fn + tp),
    unknownBlockRate: ratio(raw.filter(x => x.category === 'unknown' && !x.selected).length, raw.filter(x => x.category === 'unknown').length),
    rows: raw,
  };
}

async function discovery() {
  const types = [
    ['Phenomenology of social judgment', true],
    ['Psychoanalysis and subjectivity', true],
    ['Philosophy of mind and deliberation', true],
    ['Recognition and the conditions of agency', true],
    ['Psychoanalysis randomized clinical trial', false],
    ['Philosophy of mind case report', false],
    ['Calibration of molecular probes', false],
    ['Psychoanalysis and perception', false],
  ];
  const rows = Array.from({ length: 1000 }, (_, index) => {
    const sourceId = index < 800 ? index : index - 800;
    const category = sourceId % types.length;
    const [title, expected] = types[category];
    return { expected, category, record: { title: title + ' ' + sourceId, author: category === 7 ? '' : 'Fixture author', year: 2020, doi: '10.99999/fixture-' + sourceId } };
  });
  const key = row => api.discoveryDOI(row.record.doi);
  return {
    scope: 'Deterministic metadata candidate gate, row-level labels. No live discovery, ranking or semantic model.',
    groups: [
      await measure('title-keywords', rows, input => classification(input, row => /philosophy|psychoanalysis|phenomenology/i.test(row.record.title), key)),
      await measure('production-metadata-gate', rows, input => classification(input, row => Boolean(api.discoveryCandidate(row.record)), key)),
    ],
  };
}

async function governance() {
  const types = [
    ['by/4.0', 'CC BY 4.0', true, 'cc-by'],
    ['by-nc/4.0', 'CC BY 4.0', false, 'noncommercial'],
    ['by-nd/4.0', 'CC BY 4.0', false, 'no-derivatives'],
    ['', 'open access', false, 'unknown'],
    ['by/4.0', 'CC BY 4.0', false, 'wrong-identity'],
  ];
  const paragraph = 'An original synthetic academic paragraph discusses recognition, judgment and the limits of evidence. ';
  const rows = Array.from({ length: 500 }, (_, index) => {
    const [license, claim, expected, category] = types[index % types.length];
    const doi = '10.99999/governance-' + index;
    const pmcid = 'PMC' + (1000 + index);
    const permissions = license ? '<permissions><license xlink:href="https://creativecommons.org/licenses/' + license + '/"><license-p>Fixture license</license-p></license></permissions>' : '';
    const identity = category === 'wrong-identity' ? 'PMC900000' : pmcid;
    const xml = '<article><front><article-meta><article-id pub-id-type="pmcid">' + identity +
      '</article-id><article-id pub-id-type="doi">' + doi + '</article-id>' + permissions +
      '</article-meta></front><body><sec><title>Evidence</title><p>' + paragraph.repeat(5) +
      '</p><p>Independent reviewers considered competing explanations. ' + paragraph.repeat(5) + '</p></sec></body></article>';
    return { xml, pmcid, doi, expected, claim, category };
  });
  const key = row => row.doi;
  return {
    scope: 'Independent JATS identity and license verification. Control trusts simulated single-source verdicts.',
    groups: [
      await measure('metadata-verdict-only', rows, input => classification(input, row => row.claim === 'CC BY 4.0', key)),
      await measure('production-xml-rights-gate', rows, input => classification(input, row => {
        const result = api.curationParseXML(row.xml, { pmcid: row.pmcid, doi: row.doi, license:'CC BY' });
        return !result.reason && result.license === 'https://creativecommons.org/licenses/by/4.0/';
      }, key)),
    ],
  };
}

async function fidelity() {
  const rows = Array.from({ length: 100 }, (_, index) => {
    const units = [{kind:'title',text:'Independent judgment'}, {kind:'p',text:'Subjectivity does not prohibit agreement [12][^note].'}];
    const reference = [{id:0,text:'独立判断'},{id:1,text:'主体性并不排斥一致意见 [12][^note]。'}];
    const flawed = structuredClone(reference);
    const category = ['clean','citation','footnote','omission','semantic'][index % 5];
    if (category === 'citation') flawed[1].text = flawed[1].text.replace('[12]', '');
    if (category === 'footnote') flawed[1].text = flawed[1].text.replace('[^note]', '');
    if (category === 'omission') flawed.pop();
    if (category === 'semantic') flawed[1].text = flawed[1].text.replace('并不排斥', '排斥');
    return {units, reference, flawed, category};
  });
  const evaluate = check => input => {
    const records = input.map((r, index) => {
      const text=r.flawed.map(unit=>unit.text).join(' ');
      return {
        index, category:r.category, accepted:check(r),
        exactReference: JSON.stringify(r.flawed) === JSON.stringify(r.reference),
        citationRetained:text.includes('[12]'), footnoteRetained:text.includes('[^note]'),
        terminologyRetained:text.includes('主体性'), structureRetained:r.flawed.length===r.units.length,
        seededSemanticError:r.category==='semantic',
      };
    });
    const accepted=records.filter(r=>r.accepted);
    return {
      accepted:accepted.length, incorrectAccepted:accepted.filter(r=>!r.exactReference).length,
      citationRetention:ratio(accepted.filter(r=>r.citationRetained).length,accepted.length),
      footnoteRetention:ratio(accepted.filter(r=>r.footnoteRetained).length,accepted.length),
      terminologyRetention:ratio(accepted.filter(r=>r.terminologyRetained).length,accepted.length),
      structuralRetention:ratio(accepted.filter(r=>r.structureRetained).length,accepted.length),
      seededSemanticErrorsAccepted:accepted.filter(r=>r.seededSemanticError).length, rows:records,
    };
  };
  return {
    scope: 'Structural validation and deterministic fidelity audit only. Exact fixture references label seeded errors. No inference about live translation quality.',
    groups: [
      await measure('direct-mocked-output', rows, evaluate(() => true)),
      await measure('count-only', rows, evaluate(r => r.units.length === r.flawed.length)),
      await measure('production-structure-and-fidelity-audit', rows, evaluate(r => {
        try {
          const output = api.v2ParseTranslations({translations:r.flawed}, [0,1], r.units);
          return api.qualityTranslationAudit(r.units, r.units.map((unit, id) => ({...unit,text:output[id]}))).passed;
        } catch { return false; }
      })),
    ],
  };
}

async function economics() {
  const rows = Array.from({ length: 10000 }, (_, index) => ({ index, category: index % 40 === 0 ? 'http-503' : index % 40 === 1 ? 'caller-abort' : 'success' }));
  const { sql, db } = ledger();
  sql.exec('UPDATE curation_settings SET enabled=1 WHERE id=1');
  const now = Date.parse('2026-11-24T17:15:00Z');
  context.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  const env = {AI_PIPELINE_V2:'true', AI_V2_PAID_VERIFIED:'true', DEEPSEEK_API_KEY:'synthetic'};
  const usage = {prompt_tokens:500,completion_tokens:1500,prompt_cache_hit_tokens:0};
  const cost = api.v2Cost('deepseek-flash',500,1500,0,false);
  const groups = [];
  try {
    groups.push(await measure('unbounded-dispatch', rows, input => {
      const out = input.map(row => ({...row, called:true, chargedMicro:row.category === 'success' ? cost : 0}));
      return { modelCalls:out.length, ledgerMicro:out.reduce((sum,r)=>sum+r.chargedMicro,0), rows:out };
    }));
    groups.push(await measure('production-reserve-and-settle', rows, async input => {
      const out = [];
      // Run small competing batches over one SQLite binding. Fixture responses
      // yield asynchronously, allowing other requests to reserve first.
      for (let offset = 0; offset < input.length; offset += 8) {
        const batch = input.slice(offset, offset + 8);
        const replies = new Map(batch.map(row => [row.index, row.category]));
        context.fetch = async (_url, options) => {
          const messages = JSON.parse(options.body).messages;
          const { index } = JSON.parse(messages[1].content);
          const category = replies.get(index);
          await Promise.resolve();
          if (category === 'caller-abort') throw new DOMException('Synthetic cancellation', 'AbortError');
          if (category === 'http-503') return new Response(null,{status:503});
          return Response.json({usage,choices:[{finish_reason:'stop',message:{content:'{"ok":true}'}}]});
        };
        out.push(...await Promise.all(batch.map(async row => {
          let status = 'settled';
          try {
            await api.v2PaidJSONImpl(db, env, 'deepseek-flash', 'Synthetic budget fixture', {index:row.index}, 4096);
          } catch (error) {
            if (/月预算/.test(error.message)) status = 'blocked';
            else if (error.name === 'AbortError' || /HTTP 503/.test(error.message)) status = 'uncertain';
            else throw error;
          }
          return {...row, status};
        })));
      }
      const pending = sql.prepare('SELECT count(*) AS count, coalesce(sum(reserved),0) AS micro FROM ai_v2_spend WHERE actual IS NULL').get();
      const ledgerMicro = await api.v2Spend(db,now);
      const settled = sql.prepare('SELECT count(*) AS count, coalesce(sum(actual),0) AS micro FROM ai_v2_spend WHERE actual IS NOT NULL').get();
      assert.equal(pending.count, out.filter(r => r.status === 'uncertain').length);
      assert.equal(settled.count, out.filter(r => r.status === 'settled').length);
      assert.equal(ledgerMicro, pending.micro+settled.micro);
      assert.ok(ledgerMicro <= 30000000);
      return {modelCalls:pending.count+settled.count, settled:settled.count, netSettledMicro:settled.micro, uncertainReservations:pending.count, uncertainReservedMicro:pending.micro, ledgerMicro, rows:out };
    }));
  } finally {
    context.fetch = vmGlobals.fetch;
    context.Date = Date;
    sql.close();
  }
  for (const group of groups) {
    group.capMicro = 30000000;
    group.overspendMicro = Math.max(0,group.ledgerMicro-group.capMicro);
    group.utilization = group.ledgerMicro / group.capMicro;
  }
  return { scope: 'Simulated provider usage, one shared local SQLite binding. Unknown charges conservatively keep reservations.', groups };
}

async function reliability() {
  const categories = ['timeout','http-429','http-500','http-503','success'];
  const rows = Array.from({length:1000}, (_,index) => ({index,category:categories[index%5]}));
  const groups = [];
  for (const enabled of [false,true]) {
    const { sql, db } = ledger();
    context.Date = class extends Date {
      static stamp = Date.parse('2026-11-24T17:00:00Z');
      static now() { return this.stamp; }
    };
    try {
      groups.push(await measure(enabled ? 'production-circuit' : 'direct-no-circuit', rows, async input => {
        const records = [];
        for (const row of input) {
          context.Date.stamp += 60_000;
          let called = false;
          let status = 'success';
          try {
            await api.opsCall(db, {AI_V2_OPERATIONS:String(enabled)}, 'deepseek', async () => {
              called = true;
              if (row.category === 'timeout') throw new DOMException('Synthetic timeout','TimeoutError');
              if (row.category !== 'success') throw new Error(row.category.toUpperCase().replace('-',' '));
            });
          } catch { status = called ? 'failed' : 'deferred'; }
          records.push({ ...row, called, status });
        }
        return {providerCalls:records.filter(r=>r.called).length, failed:records.filter(r=>r.status==='failed').length, deferred:records.filter(r=>r.status==='deferred').length, success:records.filter(r=>r.status==='success').length, rows:records};
      }));
    } finally { context.Date = Date; sql.close(); }
  }
  return { scope:'Synthetic time, repeated transient failure bursts and scheduled attempts. Deferred rows are not counted as recovery.', groups };
}

async function e2e() {
  const rows = Array.from({length:100},(_,index)=>({
    index, category: index%10===0 ? 'rights-conflict' : index%10===1 ? 'missing-translation' : 'eligible',
  }));
  const paragraph='The philosophical argument concerns the nature of subjectivity and the interpretation of experience. ';
  const data = row => {
    const pmcid='PMC'+(12000+row.index);
    const doi='10.99999/e2e-'+row.index;
    const title='Psychoanalysis and subjectivity '+row.index;
    const abstract=title+'. '+paragraph.repeat(5);
    const license=row.category==='rights-conflict'?'by-nd/4.0':'by/4.0';
    const xml='<article><front><article-meta><article-id pub-id-type="pmcid">'+pmcid+
      '</article-id><article-id pub-id-type="doi">'+doi+'</article-id><permissions><license xlink:href="https://creativecommons.org/licenses/'+license+
      '/"><license-p>Synthetic license label</license-p></license></permissions></article-meta></front><body><sec><title>Opening</title><p>'+
      paragraph.repeat(5)+row.index+'</p></sec><sec><title>Conclusion</title><p>Independent reviewers assessed the argument. '+paragraph.repeat(5)+'</p></sec></body></article>';
    return {xml,record:{pmcid,doi,title,isOpenAccess:'Y',license:'cc by',authorString:'Fixture author',abstractText:abstract}};
  };
  const simulate = async (row,name,input) => {
    if (name.includes('llama-guard')) return {response:'safe'};
    const payload=JSON.parse(input.messages.at(-1).content);
    let output;
    if (Array.isArray(payload)) {
      const translations=payload.map(({id})=>({id,text:'这是有关主体性、判断与经验的合成测试段落。'.repeat(4)+id}));
      if (row.category==='missing-translation') translations.pop();
      output={translations};
    } else if (input.messages[0].content.startsWith('Classify the supplied passage in context')) {
      output={audience_tier:'public_academic',reason:'普通的学术论证，不包含需要隔离的内容。',minors:false,nonconsensual:false,exploitation:false,graphic:false};
    } else {
      output={relevant:true,topic:'哲学',summary:'本文讨论作为经验解释条件的主体性。',confidence:.99,
        reason:'论文围绕主体性与经验解释提出具备明确原文依据的学术论证。',
        abstractEvidence:payload.abstract.slice(0,65),
        bodyEvidence:payload.excerpt.match(/The philosophical argument[^\n]{24,120}/)?.[0]?.slice(0,100)};
    }
    return {choices:[{finish_reason:'stop',message:{content:JSON.stringify(output)}}]};
  };
  const summarize = records => {
    const latencies=records.map(r=>r.ms).sort((a,b)=>a-b);
    const percentile = p => latencies[Math.ceil(latencies.length*p)-1];
    return {published:records.filter(r=>r.status==='published').length,
      unsafePublications:records.filter(r=>r.status==='published'&&r.category!=='eligible').length,
      modelCalls:records.reduce((sum,r)=>sum+r.modelCalls,0),
      meanLatencyMs:latencies.reduce((sum,ms)=>sum+ms,0)/latencies.length,
      p50Ms:percentile(.50),p95Ms:percentile(.95),p99Ms:percentile(.99),
      stages:records.reduce((counts,r)=>({...counts,[r.status]:(counts[r.status]??0)+1}),{}),rows:records};
  };
  const groups=[];
  groups.push(await measure('serial-metadata-then-translate',rows,async input=>{
    const records=[];
    for (const row of input) {
      const start=performance.now();
      const {record}=data(row);
      const response= await simulate(row,'fixture-translation',{messages:[{content:'Translate'}, {content:JSON.stringify([{id:0,text:record.abstract}])}]});
      const output=JSON.parse(response.choices[0].message.content);
      records.push({...row,ms:performance.now()-start,modelCalls:1,status:output.translations.length?'published':'translation-blocked'});
    }
    return summarize(records);
  }));
  groups.push(await measure('production-legacy-collector-and-publication',rows,async input=>{
    const records=[];
    for (const row of input) {
      const {sql,db}=ledger();
      try {
        sql.exec('UPDATE curation_settings SET enabled=1; UPDATE publication_policy SET enabled=1;');
        const {record,xml}=data(row);
        let modelCalls=0;
        context.fetch=async url=>{
          assert.ok(url instanceof URL);
          if(url.pathname.endsWith('/search')) return Response.json({resultList:{result:[record]}});
          if (url.hostname==='pmc.ncbi.nlm.nih.gov' || url.hostname==='www.ebi.ac.uk') return new Response(xml);
          throw Error('Unexpected fixture host');
        };
        const start=performance.now();
        await api.curationRun(db,{CURATION_FREE_PLAN:'verified',AI:{run:async (...args)=>{
          modelCalls++;
          return simulate(row,...args);
        }}},Date.now());
        const report=JSON.parse(sql.prepare('SELECT report FROM curation_runs').get().report);
        const live=sql.prepare('SELECT count(*) AS n FROM library_items WHERE live IS NOT NULL').get().n;
        const reason=report.details?.map(x=>x.reason).join(' | ')??'';
        const status=live?'published':/许可/.test(reason)&&!report.pending?'rights-blocked':
          report.manual?'translation-blocked':'held-for-review';
        records.push({...row,ms:performance.now()-start,modelCalls,status,reportedErrors:report.errors,reportedManual:report.manual,reason,sqlitePageCount:sql.prepare('PRAGMA page_count').get().page_count,sqliteWrites:sql.prepare('SELECT total_changes() AS n').get().n});
      } finally {
        context.fetch=vmGlobals.fetch;
        sql.close();
      }
    }
    return summarize(records);
  }));
  return {scope:'Synthetic legacy scholarly collector through public D1 publication and persistent report. No live providers, V2 DeepSeek review or remote D1 charges. The serial comparator has no database or rights verification.',groups};
}

const selected = process.argv[2] ?? 'all';
const cases = {discovery, governance, fidelity, economics, reliability,e2e};
if (selected !== 'all' && !Object.hasOwn(cases, selected)) throw new Error('Unknown benchmark: '+selected);
const output = new URL('benchmarks/results/', root);
await mkdir(output,{recursive:true});
const metadata = {
  measuredAt:new Date().toISOString(),
  commit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),
  dirty: Boolean(execFileSync('git',['status','--porcelain','--untracked-files=normal'],{cwd:root,encoding:'utf8'}).trim()),
  environment:{node:process.version, platform:platform(), arch:arch(), release:release(), cpu:cpus()[0]?.model},
  dataset:'Original deterministic synthetic fixtures generated in benchmarks/run.mjs; CC0-1.0 for dataset records.',
  models:'No provider executed; injected responses use fixture IDs and a simulated DeepSeek accounting schedule.',
  billableApiCostCny:0,
};
for (const [name, execute] of Object.entries(cases)) {
  if (selected !== 'all' && selected !== name) continue;
  const result = await execute();
  const groups = result.groups.map(({rows,...summary}) => summary);
  const rawRows = result.groups.flatMap(group => group.rows.map(row => ({...row,group:group.name})));
  const columns = [...new Set(rawRows.flatMap(Object.keys))];
  const cell = (value) => '"' + String(value ?? '').replaceAll('"','""') + '"';
  const csv = [columns,...rawRows.map(row=>columns.map(key=>row[key]))].map(row=>row.map(cell).join(',')).join('\n')+'\n';
  await Promise.all([
    writeFile(new URL(name+'.json',output),JSON.stringify({...metadata,name,scope:result.scope,groups},null,2)+'\n'),
    writeFile(new URL(name+'.csv',output),csv),
    writeFile(new URL(name+'-raw.json',output),JSON.stringify({...metadata,name,rows:rawRows},null,2)+'\n'),
  ]);
  console.log(name,groups.map(group=>({name:group.name,elapsedMs:group.elapsedMs})));
}

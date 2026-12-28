import { composeWorker } from './worker-modules.mjs';

const commit = process.env.ALETHEIA_RELEASE_COMMIT || 'untracked';
if (commit !== 'untracked' && !/^[0-9a-f]{40}$/.test(commit)) throw Error('Invalid ALETHEIA_RELEASE_COMMIT');
process.stdout.write(`const collectorBuildCommit=${JSON.stringify(commit)};
${await composeWorker('collector')}
export default {
  async scheduled(controller, env) {
    // Bound maintenance work independently from the publication budget and queue.
    if(env.DB && new Date(controller.scheduledTime).getUTCMinutes()===37){
      const now=Math.floor(controller.scheduledTime/1000);
      try{
        const core=database(env.DB);
        await core.batch([
          core.stmt('DELETE FROM club_write_events WHERE event IN (SELECT event FROM club_write_events WHERE created<=? ORDER BY created LIMIT 500)',now-3600),
          core.stmt('DELETE FROM club_auth_attempts WHERE event IN (SELECT event FROM club_auth_attempts WHERE created<=? ORDER BY created LIMIT 500)',now-300)
        ]);
      }catch{console.warn('Club maintenance skipped');}
    }
    const limits = collectorLimits(env);
    if (!limits) return;
    const raw = connectDatabase(env);
    const db = collectorBudgetDB(raw,limits);
    const stamp=controller.scheduledTime;
    const roundRobin = v2Enabled(env) && env.AI_V2_ROUND_ROBIN === 'true';
    if(limits.dailyRows&&(!roundRobin||env.AI_V2_OPERATIONS!=='true'))return;
    let claim=null,completed=false;
    try {
      if(limits.dailyRows){
        claim=await collectorAdaptiveClaim(raw,limits,stamp);
        if(!claim)return;
      }else if(!await collectorClaim(db,limits,stamp))return;
      const lane=limits.dailyRows?collectorAdaptiveLane(limits,stamp):'hourly';
      if(roundRobin&&lane==='active-continuation')env=await opsAIEnvironment(db,env);
      if(lane==='fast-review'){
        if(!await collectorFastReviewReady(db,env,stamp)){completed=true;return;}
      }else {
        await libraryInit(db);
        if(roundRobin&&lane!=='hourly'&&!await collectorRegularReady(db,env,stamp,lane)){completed=true;return;}
      }
      if(roundRobin&&lane!=='active-continuation')env=await opsAIEnvironment(db,env);
      const result = await opsCron(db, env, leased => roundRobin
        ? (lane==='fast-review'?collectorFastReviewWork(leased,env,stamp):lane!=='hourly'?collectorActiveWork(leased,env,stamp,lane):rrScheduled(leased,env,stamp))
        : runCollector(leased, env, stamp), {allowUnmigrated:!roundRobin});
      completed=true;
      if (result !== undefined) console.info(roundRobin ? 'Round-robin scheduler' : 'Collector scheduler', result);
    } finally {
      const usage=db.usage();
      if(claim)await collectorAdaptiveSettle(raw,limits,claim,usage,completed);
      console.info('D1 collector usage',JSON.stringify(usage));
    }
  },
  async fetch(request, env) { return legacyBatchFetch(request, env); },
};
async function runCollector(db, env, scheduledTime) {
  let translationBusy=false;
  if (v2PaidEnabled(env) && v2ExecutionWindow(env)) {
    try { const result=(env.AI_LEGACY_LOCAL_ONLY==='true'?null:await legacyScheduledStep(db,env))??await v2TranslationRun(db,env);translationBusy=typeof result!=='string'||!result.startsWith('V2 无翻译任务');console.info('V2 translation',result); }
    catch (error) { translationBusy=true;console.warn('V2 translation failed'); }
  }
  const jobs=translationBusy?await Promise.allSettled([Promise.resolve('V2 翻译优先'),Promise.resolve({result:'本轮延后'}),Promise.resolve('本轮延后')]):v2Enabled(env)?[
    ...(await Promise.allSettled([curationRun(db,env,scheduledTime)])),
    ...(await Promise.allSettled([libraryCollect(db,null)])),
    ...(await Promise.allSettled([discoveryRun(db,env,scheduledTime)]))
  ]:await Promise.allSettled([
    curationRun(db,env,scheduledTime),
    libraryCollect(db,null),
    discoveryRun(db,env,scheduledTime)
  ]);
  await v2DigestPublishSweep(db,env);
  const publication = await autoPublishSweep(db);
  console.info('Auto-publication sweep', JSON.stringify(publication));
  if (jobs[0].status === 'fulfilled' && jobs[0].value.startsWith('采集批次完成')) {
    console.info('Automated literature collection', jobs[0].value);
  }
  console.info('Library collection', jobs[1].status === 'fulfilled' ? jobs[1].value.result : 'failed');
  console.info('Metadata discovery', jobs[2].status === 'fulfilled' ? jobs[2].value : 'failed');
  for (const job of jobs) if (job.status === 'rejected') throw job.reason;
}
`);

import { routeContent, publicationGate, estimateMicroUnits, providerState } from '../src/reference-policy.mjs';
import { fidelityVerdict, v2HardTranslation } from '../src/translation.mjs';
const original=[{kind:'p',text:'Recognition is a social process. [^1]'},{kind:'reference',text:'Example reference.'}];
const translated=[{kind:'p',text:'承认是一个社会过程。[^1]'},{kind:'reference',text:'Example reference.'}];
const route=routeContent({license:'CC BY',rightsVerified:true,adapterReady:true});
const structurePassed=v2HardTranslation(original,translated).length===0;
const fidelityPassed=fidelityVerdict({units:[{id:0,ok:true,issue:'none'}]},[0]);
const report=publicationGate({route,rightsVerified:true,audience:'public_academic',editorialPassed:true,structurePassed,fidelityPassed,publishEnabled:true});
console.log(JSON.stringify({mode:'synthetic example; no live model calls',route,structurePassed,fidelityPassed,publication:report,
illustrativeCostMicroUnits:estimateMicroUnits({input:1000,output:500,cached:250},{inputRate:1,outputRate:2,cachedRate:.1}),
provider:providerState({failures:2},{now:100,outcome:'transient'})},null,2));

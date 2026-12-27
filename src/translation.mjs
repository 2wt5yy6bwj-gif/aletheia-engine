// Extracted from Aletheia's editorial pipeline; exported for standalone use.
function v2Words(s) { return String(s||'').match(/\b[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*\b/gu)||[]; }
export function v2HardTranslation(original, translated) {
  const issues=[]; if(!Array.isArray(original)||!Array.isArray(translated)||original.length!==translated.length) return ['段落数量不匹配'];
  let en=0, zh=0;
  for(let i=0;i<original.length;i++) {
    const a=original[i], b=translated[i];
    if(a?.kind!==b?.kind||typeof a?.text!=='string'||typeof b?.text!=='string'||!b.text.trim()) { issues.push(`段落 ${i+1} 结构异常`);continue; }
    if(a.kind==='reference'){if(a.text!==b.text)issues.push(`参考文献 ${i+1} 被改动`);continue;}
    if(/^\s*(?:好的[，, ]*(?:以下|这是)|以下是(?:完整)?译文|sure[,! ]+here (?:is|are)|as an ai)/iu.test(b.text))issues.push(`段落 ${i+1} 含模型话术`);
    const notes=a.text.match(/\[\^[A-Za-z0-9_-]{1,40}\]/g)||[];
    if(notes.some(note=>!b.text.includes(note)))issues.push(`段落 ${i+1} 缺少脚注链接`);
    if(a.kind!=='title'){en+=v2Words(a.text).length;zh+=(b.text.match(/\p{Script=Han}/gu)||[]).length;}
  }
  if(zh===0||(en>=20&&zh/en<0.5))issues.push('中文译文明显缺失或过短');
  return issues;
}

export function fidelityVerdict(result,ids){
 return !!result&&Array.isArray(result.units)&&result.units.length===ids.length&&result.units.every((u,i)=>u?.id===ids[i]&&typeof u.ok==='boolean'&&['none','omission','addition','meaning','negation','modality','terminology','attribution'].includes(u.issue)&&(u.ok===(u.issue==='none')));
}

export function fidelityGroups(units,output){
 const groups=[];let ids=[],size=0;
 for(let i=0;i<units.length;i++){
  if(units[i].kind==='reference')continue;
  const bytes=new TextEncoder().encode(JSON.stringify({id:i,source:units[i].text,translation:output[i].text})).length;
  if(bytes>30000)throw Error('语义复核单段超限');
  if(ids.length&&(size+bytes>12000||ids.length>=8)){groups.push(ids);ids=[];size=0;}
  ids.push(i);size+=bytes;
 }
 if(ids.length)groups.push(ids);return groups;
}

export function fidelityProValid(result,pairs){
 return Array.isArray(result?.units)&&result.units.length===pairs.length&&result.units.every((x,i)=>x?.id===pairs[i].id&&typeof x.disagreement==='boolean'&&typeof x.sourceQuote==='string'&&x.sourceQuote.trim().length>=8&&x.sourceQuote.length<=240&&pairs[i].source.includes(x.sourceQuote)&&typeof x.reason==='string'&&x.reason.trim().length>=12&&x.reason.length<=500);
}

export function qualityStructuredJSON(raw,message='AI JSON 无效'){
 if(typeof raw!=='string')throw Error(message);
 const text=raw.replace(/^\uFEFF/,'').trim(),fence=/^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
 try{return JSON.parse(fence?fence[1]:text);}catch{throw Error(message);}
}

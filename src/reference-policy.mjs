// Standalone illustrative adapter; no production configuration or credentials.
export function routeContent({license, rightsVerified, digestOnly, adapterReady} = {}) {
  if (digestOnly === true) return 'digest';
  if (rightsVerified === true && adapterReady === true &&
      ['CC BY', 'CC0', 'public-domain-worldwide'].includes(license)) return 'full_text';
  return 'metadata';
}
export function publicationGate(record = {}) {
  const checks = {
    rights: record.route === 'full_text' && record.rightsVerified === true,
    audience: record.audience === 'public_academic',
    editorial: record.editorialPassed === true,
    fidelity: record.fidelityPassed === true,
    structure: record.structurePassed === true,
    enabled: record.publishEnabled === true
  };
  return { allowed: Object.values(checks).every(Boolean), reasons: Object.keys(checks).filter(key => !checks[key]) };
}
export function estimateMicroUnits({input, output, cached=0}, {inputRate, outputRate, cachedRate, exchange=1}) {
  if (![input, output, cached].every(n=>Number.isSafeInteger(n)&&n>=0) || cached>input ||
      ![inputRate,outputRate,cachedRate,exchange].every(n=>Number.isFinite(n)&&n>=0)) throw new Error('Invalid usage or rates');
  const result = Math.ceil(((input-cached)*inputRate+cached*cachedRate+output*outputRate)*exchange);
  if (!Number.isSafeInteger(result)) throw new Error('Cost out of range');
  return result;
}
export function providerState({failures=0, paused=false, openUntil=0}={}, {now=0, outcome}={}) {
  if (outcome==='success') return {failures:0,paused,openUntil:0};
  if (outcome==='auth') return {failures:0,paused,openUntil:Math.max(openUntil,now+3600)};
  if (outcome==='transient') return {failures:failures+1,paused,openUntil:failures>=2?Math.max(openUntil,now+1800):openUntil};
  return {failures,paused,openUntil};
}

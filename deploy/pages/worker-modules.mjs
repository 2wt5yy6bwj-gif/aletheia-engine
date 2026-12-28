import { readFile } from 'node:fs/promises';

const shared = [
  '../../public/assets/content.js',
  'worker.js',
  'quality.js',
  'library.js',
  'vendor/saxes.js',
  'curation.js',
  'discovery.js',
  'public-domain.js',
  'auto-publication.js',
  'legacy-translation.js',
];

const exclusive = {
  pages: ['club-security.js', 'club-migration.js', 'profile.js', 'publication-monitor.js', 'admin-content.js'],
  collector: ['collector-budget.js', 'legacy-batch-api.js'],
};

export async function composeWorker(target, transform = (_, source) => source) {
  return (await Promise.all([...shared, ...exclusive[target]].map(async path => {
    const source = await readFile(new URL(path, import.meta.url), 'utf8');
    return transform(path, source);
  }))).join('\n');
}

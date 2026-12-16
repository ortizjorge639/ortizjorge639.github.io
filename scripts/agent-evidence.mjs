import { retrievePublicEvidence } from './build-agent-pack.mjs';

// One bounded JSON argument; no stdin streams, network, model calls, or actions.
try {
  if (process.argv.length !== 3 || Buffer.byteLength(process.argv[2]) > 4096) throw new Error('Provide one JSON input, at most 4096 bytes.');
  const result = await retrievePublicEvidence(JSON.parse(process.argv[2]));
  console.log(JSON.stringify(result, null, 2));
} catch {
  console.error(JSON.stringify({ error: 'invalid_or_unavailable_evidence', message: 'Provide a question (1–1200 characters) and optional valid projectId. Public evidence must be available and valid.' }));
  process.exitCode = 1;
}

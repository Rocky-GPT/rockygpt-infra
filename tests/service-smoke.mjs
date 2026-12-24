const required = ['UI_URL', 'BRAIN_URL'];
for (const name of required) {
  if (!process.env[name]?.trim()) throw new Error(`${name} is required.`);
}

const base = (name) => process.env[name].replace(/\/+$/, '');
const uiHeaders = process.env.VERCEL_AUTOMATION_BYPASS_SECRET
  ? { 'x-vercel-protection-bypass': process.env.VERCEL_AUTOMATION_BYPASS_SECRET }
  : {};

async function request(label, url, init, expected = 200) {
  const headers = {
    ...(url.startsWith(base('UI_URL')) ? uiHeaders : {}),
    ...(init?.headers || {}),
  };
  const started = performance.now();
  const response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(90_000) });
  const elapsed = Math.round(performance.now() - started);
  if (response.status !== expected) {
    throw new Error(`${label} answered ${response.status}; expected ${expected}.`);
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new Error(`${label} did not return JSON.`);
  }
  console.log(`${label}: ${response.status} in ${elapsed}ms`);
  return response.json();
}

// The Brain first: it can scale to zero, and the UI's own readiness check waits only 3 seconds for
// it. This request wakes it.
const brain = await request('brain readiness', `${base('BRAIN_URL')}/readiness`);
await request('UI readiness', `${base('UI_URL')}/api/readiness`);

// The Brain answers /v1/* only with the shared service token (SERVICE_TOKEN, sent as
// x-rockygpt-environment-token). Any answer but 401 without it means the gate is open. This check
// and the next one make no model call.
await request(
  'brain chat without the service token',
  `${base('BRAIN_URL')}/v1/chat`,
  { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'null' },
  401
);

// With the token, a malformed body must reach the Brain's own validation.
const serviceToken = (process.env.SERVICE_TOKEN || process.env.STAGING_SERVICE_TOKEN)?.trim();
if (serviceToken) {
  await request(
    'invalid brain chat request',
    `${base('BRAIN_URL')}/v1/chat`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-rockygpt-environment-token': serviceToken },
      body: 'null',
    },
    422
  );
} else {
  console.log('invalid brain chat request: skipped (no SERVICE_TOKEN)');
}

// Everything above stays green while no student gets an answer. On November 11 and December 24, 2026
// the prepaid OpenAI credit was used up, and only a person's own question showed it. So one real
// question goes to the model, for about a twentieth of a cent.
if (serviceToken) {
  const reply = await request('one real question', `${base('BRAIN_URL')}/v1/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-rockygpt-environment-token': serviceToken },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'What is the capital of France?' }] }),
  });
  if (!/\bParis\b/.test(reply.answer)) {
    throw new Error(
      `The bot does not answer. It said: "${String(reply.answer).slice(0, 80)}" ` +
        'If the OpenAI credit is used up, only the owner can add money: ' +
        'https://platform.openai.com/settings/organization/billing/'
    );
  }
}

// A Brain with old facts is ready and answers, so nothing else notices when the nightly job stops.
// The job names each release after the time of its run, for example 20261222T084146Z-refresh.
const published = Date.parse(
  String(brain.release_version).replace(
    /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z.*$/,
    '$1-$2-$3T$4:$5:$6Z'
  )
);
const hours = Math.round((Date.now() - published) / 3_600_000);
if (!(hours <= 36)) {
  throw new Error(
    `The campus facts (${brain.release_version}) are ${hours} hours old. The nightly job has stopped publishing.`
  );
}
if (brain.failed_steps?.length) {
  throw new Error(
    `The last nightly job could not renew: ${brain.failed_steps.join(', ')}. Its log says why.`
  );
}
console.log(`campus facts: ${hours} hours old`);

console.log('cross-service smoke: passed');

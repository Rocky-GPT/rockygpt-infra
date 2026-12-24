import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';

const named = (hoursAgo) =>
  `${new Date(Date.now() - hoursAgo * 3_600_000).toISOString().replace(/[-:]|\.\d+/g, '')}-refresh`;

/** Runs the smoke test against a site that is healthy but for its `readiness` and its `answer`. */
async function smoke(readiness, answer = 'General answer: Paris.') {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    const chat = request.url === '/v1/chat';
    const allowed = request.headers['x-rockygpt-environment-token'] === 'token';
    const asked = body !== '' && JSON.parse(body)?.messages?.length === 1;
    const status = !chat || (allowed && asked) ? 200 : allowed ? 422 : 401;
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(request.url === '/readiness' ? readiness : { answer }));
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  const run = spawn(process.execPath, [new URL('service-smoke.mjs', import.meta.url).pathname], {
    env: { UI_URL: url, BRAIN_URL: url, SERVICE_TOKEN: 'token' },
  });
  let output = '';
  for (const stream of [run.stdout, run.stderr]) stream.on('data', (text) => (output += text));
  const [code] = await once(run, 'close');
  server.close();
  return { code, output };
}

test('passes when the facts are from last night', async () => {
  const { code, output } = await smoke({ release_version: named(20), failed_steps: [] });
  assert.equal(code, 0, output);
  assert.match(output, /campus facts: 20 hours old/);
  // The Brain that was released on December 22, 2026 does not name failed steps yet.
  assert.equal((await smoke({ release_version: named(35) })).code, 0);
});

test('fails when the nightly job stopped, or left a part of the facts old', async () => {
  const stopped = await smoke({ release_version: named(40) });
  assert.equal(stopped.code, 1);
  assert.match(stopped.output, /40 hours old\. The nightly job has stopped/);
  assert.equal((await smoke({ release_version: 'unavailable' })).code, 1);
  const partly = await smoke({ release_version: named(3), failed_steps: ['events', 'groups'] });
  assert.equal(partly.code, 1);
  assert.match(partly.output, /could not renew: events, groups/);
});

test('fails when the bot is ready but does not answer', async () => {
  const words = "RockyGPT couldn't complete that request right now. Please try again.";
  const { code, output } = await smoke({ release_version: named(3), failed_steps: [] }, words);
  assert.equal(code, 1);
  assert.match(output, /does not answer\. It said: "RockyGPT couldn't complete/);
  assert.match(output, /platform\.openai\.com/);
});

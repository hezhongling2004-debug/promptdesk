import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const answer = 'PromptDesk runtime OK';

function messagesStream(res, request) {
  for (const event of [
    { type: 'message_start', message: { id: 'msg-promptdesk-test', type: 'message', role: 'assistant',
      model: request.model, content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' }
  ]) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
  res.end();
}

function fakeModel(requests) {
  return http.createServer(async (req, res) => {
    try {
      const messages = req.url?.endsWith('/messages');
      if (req.method !== 'POST' || !(messages || req.url?.endsWith('/chat/completions'))) {
        res.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(request);
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      if (messages) {
        messagesStream(res, request);
        return;
      }
      const chunk = { id: 'chatcmpl-promptdesk-test', object: 'chat.completion.chunk', created: 1, model: request.model };
      for (const choice of [
        { index: 0, delta: { role: 'assistant', content: answer }, finish_reason: null },
        { index: 0, delta: {}, finish_reason: 'stop' }
      ]) res.write('data: ' + JSON.stringify({ ...chunk, choices: [choice] }) + '\n\n');
      res.end('data: [DONE]\n\n');
    } catch (error) {
      res.destroy(error);
    }
  });
}

function testEnvironment(env) {
  // Keep the OS launch environment and use only a disposable provider credential.
  const allowed = /^(?:PATH|TMPDIR|TEMP|TMP|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT)$/i;
  return Object.fromEntries(Object.entries(env).filter(([key]) => allowed.test(key)));
}

export async function verifyHarness({ cwd, name, skillPath, bodyMarker, env = process.env }) {
  const cli = env.PROMPTDESK_VERIFY_HARNESS_CLI ?? process.env.PROMPTDESK_VERIFY_HARNESS_CLI;
  assert.ok(cli && path.isAbsolute(cli), 'Set PROMPTDESK_VERIFY_HARNESS_CLI to the absolute path of the official Harness lib/bin.js.');
  assert.ok(path.isAbsolute(env.DSH_HOME || ''), 'Set DSH_HOME to the isolated Harness directory.');
  assert.ok(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name), 'Invalid Harness slash command');
  assert.ok(bodyMarker && !bodyMarker.includes('\n'), 'Expected a unique marker on one line of SKILL.md');
  const skillFile = path.resolve(skillPath);
  assert.ok((await fs.readFile(skillFile, 'utf8')).includes(bodyMarker));
  const requests = [];
  const model = fakeModel(requests);
  await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve));
  try {
    const childEnv = {
      ...testEnvironment(env),
      DSH_HOME: env.DSH_HOME,
      DSH_AGENTS_HOME: path.join(env.DSH_HOME, 'isolated-shared-skills'),
      DSH_TELEMETRY_DISABLED: '1',
      DEEPSEEK_API_KEY: 'promptdesk-local-test',
      DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + model.address().port
    };
    const text = '/' + name + ' apply the installed skill';
    const { stdout } = await exec(process.execPath, [cli, '--profile', 'headless', text], {
      cwd, env: childEnv, timeout: 60_000, windowsHide: true
    });
    assert.match(stdout, /PromptDesk runtime OK/);
    const contexts = requests.flatMap(request => request.messages || [])
      .flatMap(message => typeof message.content === 'string' ? [message.content] :
        (message.content || []).filter(block => block.type === 'text').map(block => block.text));
    const body = contexts.find(content => content?.includes('<skill_content name="' + name + '">'));
    assert.ok(body?.includes(bodyMarker), 'Harness did not load the installed SKILL.md in its model-facing invocation.');
    const installedDir = path.dirname(skillFile).replaceAll('\\', '/').toLowerCase();
    assert.ok(body.replaceAll('\\', '/').toLowerCase().includes(installedDir), 'Harness resolved a different skill resource directory.');
    console.log('DeepSeek Harness /' + name + ' loaded SKILL.md and resolved its installed resource directory.');
  } finally {
    model.closeAllConnections();
    await new Promise(resolve => model.close(resolve));
  }
}

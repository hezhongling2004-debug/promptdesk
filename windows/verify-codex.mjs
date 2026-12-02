import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

// Use a real Codex app-server with a loopback Responses fixture. The assertion
// checks whether Codex actually included the selected skill body in its request.
export async function verifyCodex({ cwd, name, skillPath, env = process.env, bodyMarker }) {
  const markdown = await fs.readFile(skillPath, 'utf8');
  const [, metadata, ...content] = markdown.split(/^---\s*$/m);
  const body = content.join('\n');
  const marker = bodyMarker ?? body.split(/\r?\n/).find(line => line.trim() && !line.startsWith('#'))?.trim();
  assert.ok(marker && body.includes(marker) && !metadata?.includes(marker),
    'Codex verification requires a marker exclusive to the skill body');
  const messages = [];
  const model = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    // Restrict evidence to message content. The skill catalog also contains descriptions.
    const injected = body.input.some(item => item.type === 'message' &&
      item.content?.some(part => typeof part.text === 'string' && part.text.includes(marker)));
    messages.push(injected);
    const item = {
      id: 'msg_verification', type: 'message', role: 'assistant', status: 'completed', phase: 'final_answer',
      content: [{ type: 'output_text', text: injected ? 'Fixture skill loaded' : 'Fixture skill missing', annotations: [] }]
    };
    const response = {
      id: 'resp_verification_' + messages.length, object: 'response', status: 'completed',
      created_at: Math.floor(Date.now() / 1000), model: 'gpt-5.4', output: [item],
      usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13,
        input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } }
    };
    const write = (type, fields) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    write('response.created', { response: { ...response, output: [], status: 'in_progress' } });
    write('response.output_item.added', { output_index: 0, item: { ...item, content: [], status: 'in_progress' } });
    write('response.output_item.done', { output_index: 0, item });
    write('response.completed', { response });
    res.end();
  });
  const configDir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'promptdesk-codex-'));
  let proc, ended, stderr = '', nextId = 0, onTurn;
  const pending = new Map();
  try {
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    await fs.writeFile(path.join(configDir, 'config.toml'), [
      'model = "gpt-5.4"',
      'model_provider = "verification"',
      'check_for_update_on_startup = false',
      '[analytics]',
      'enabled = false',
      '[model_providers.verification]',
      'name = "PromptDesk verification fixture"',
      'base_url = "http://127.0.0.1:' + model.address().port + '/v1"',
      'wire_api = "responses"'
    ].join('\n'), 'utf8');
    const systemVariables = new Set((process.platform === 'win32'
      ? ['systemroot', 'windir', 'comspec', 'pathext', 'path', 'userprofile', 'appdata', 'localappdata', 'temp', 'tmp']
      : ['path', 'tmpdir', 'user', 'logname', 'shell', 'lang']).map(key => key.toLowerCase()));
    const childEnv = Object.fromEntries(Object.entries(env).filter(([key]) => systemVariables.has(key.toLowerCase())));
    childEnv.CODEX_HOME = configDir;
    const executable = env.PROMPTDESK_VERIFY_CODEX_BIN ?? (process.platform === 'win32' ? 'codex.exe' : 'codex');
    proc = spawn(executable, ['app-server', '--listen', 'stdio://'], { cwd, env: childEnv, windowsHide: true });
    proc.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-6000); });
    proc.stdin.on('error', () => {}); // Requests are rejected when the child closes.
    let exitReason;
    ended = new Promise(resolve => {
      const exit = reason => {
        exitReason = reason;
        for (const job of pending.values()) job.reject(reason);
        onTurn?.reject(reason);
        resolve();
      };
      proc.once('error', exit);
      proc.once('close', (code, signal) => exit(new Error('Codex exited (' + (signal || code) + ')\n' + stderr)));
    });
    readline.createInterface({ input: proc.stdout }).on('line', line => {
      let packet;
      try { packet = JSON.parse(line); } catch { return; }
      if (packet.id !== undefined) {
        const job = pending.get(packet.id);
        if (packet.error) job?.reject(new Error(JSON.stringify(packet.error)));
        else job?.resolve(packet.result);
      }
      if (packet.method === 'turn/completed') onTurn?.resolve(packet.params.turn);
    });
    function request(method, params) {
      if (exitReason) return Promise.reject(exitReason);
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Codex ' + method + ' timed out\n' + stderr)), 20_000);
        pending.set(id, { resolve, reject });
        proc.stdin.write(JSON.stringify({ id, method, params }) + '\n');
        pending.get(id).cleanup = () => clearTimeout(timeout);
      }).finally(() => {
        pending.get(id)?.cleanup();
        pending.delete(id);
      });
    }
    await request('initialize', { clientInfo: { name: 'promptdesk-verification', title: 'PromptDesk validation', version: '1' },
      capabilities: null });
    proc.stdin.write('{"method":"initialized"}\n');
    const result = await request('skills/list', { cwds: [cwd], forceReload: true });
    const skills = result.data.flatMap(entry => entry.skills);
    const skill = skills.find(row => row.name === name && row.enabled);
    assert.ok(skill, 'Codex did not offer enabled skill ' + name);
    assert.equal(await fs.realpath(skill.path), await fs.realpath(skillPath));
    for (const selectedInComposer of [false, true]) {
      const thread = await request('thread/start', { cwd, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never' });
      const input = [{ type: 'text', text: '$' + name + ' Follow this skill.', text_elements: [] }];
      if (selectedInComposer) input.push({ type: 'skill', name, path: skill.path });
      const prior = messages.length;
      let timeout;
      const completed = new Promise((resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('Codex turn did not complete\n' + stderr)), 45_000);
        onTurn = { resolve, reject };
      });
      // Start response and completion can arrive very close together.
      try {
        const [, turn] = await Promise.all([request('turn/start', { threadId: thread.thread.id, input }), completed]);
        assert.equal(turn.status, 'completed', JSON.stringify(turn.error));
        const invocation = selectedInComposer ? 'composer selection' : 'typed $' + name;
        assert.ok(messages.slice(prior).includes(true), 'Codex did not inject the full skill body for ' + invocation);
      } finally {
        clearTimeout(timeout);
        onTurn = undefined;
      }
    }
    return { name, displayName: skill.interface?.displayName, scope: skill.scope };
  } finally {
    if (proc) {
      proc.kill();
      await ended;
    }
    model.closeAllConnections();
    model.close();
    await fs.rm(configDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
}

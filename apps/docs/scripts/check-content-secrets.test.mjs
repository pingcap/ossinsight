import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyFile, mkdir, mkdtemp, writeFile, rm, symlink} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {findContentSecrets} from './check-content-secrets.mjs';

test('the build command checks every published tree and reports the matching path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'docs-build-check-'));
  try {
    const script = join(root, 'scripts', 'check-content-secrets.mjs');
    await mkdir(join(root, 'scripts'));
    await copyFile(new URL('./check-content-secrets.mjs', import.meta.url), script);
    for (const tree of ['content', 'legacy-content']) {
      await mkdir(join(root, tree));
      await writeFile(join(root, tree, 'example.md'), 'Fixture marker\n-----BEGIN PRIVATE KEY-----');
    }
    await mkdir(join(root, 'public', 'blog-assets'), {recursive: true});
    await writeFile(join(root, 'public', 'blog-assets', 'chart.py'), '# fixture\n-----BEGIN PRIVATE KEY-----');
    const result = spawnSync(process.execPath, [script], {encoding: 'utf8'});
    assert.equal(result.status, 1);
    assert.deepEqual(result.stderr.trim().split('\n'), [
      'Credential-like content rejected: content/example.md:2',
      'Credential-like content rejected: legacy-content/example.md:2',
      'Credential-like content rejected: public/blog-assets/chart.py:2',
    ]);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('checks every file type and rejects links without reading their targets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'docs-assets-'));
  try {
    const names = ['.env', 'utility.sh', 'config.toml', 'data.sql', 'notebook.ipynb', 'README', 'picture.png'];
    for (const name of names) {
      await writeFile(join(root, name), Buffer.concat([Buffer.from([0, 255, 10]), Buffer.from('-----BEGIN PRIVATE KEY-----')]));
    }
    await symlink('missing', join(root, 'linked-asset'));
    await symlink('.', join(root, 'linked-directory'));
    const findings = await findContentSecrets(root);
    assert.deepEqual(findings.filter(f => f.line === 2).map(f => f.file).sort(), names.sort());
    assert.deepEqual(findings.filter(f => f.reason).map(f => f.file).sort(), ['linked-asset', 'linked-directory']);
    assert.deepEqual(await findContentSecrets(join(root, 'linked-directory')), [{file: '.', reason: 'Expected a regular directory'}]);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('rejects embedded JWTs without printing their contents', async () => {
  const root = await mkdtemp(join(tmpdir(), 'docs-secret-test-'));
  const syntheticToken = ['eyJhbGciOiJIUzI1NiJ9', Buffer.from('{"test":true}').toString('base64url'), 'testonlysignature'.repeat(3)].join('.');
  try {
    await writeFile(join(root, 'example.mdx'), `Example\nhttps://example.invalid/?token=${syntheticToken}`);
    const findings = await findContentSecrets(root);
    assert.deepEqual(findings, [{file: 'example.mdx', line: 2}]);
    assert.equal(JSON.stringify(findings).includes(syntheticToken), false);
    await writeFile(join(root, 'example.mdx'), 'Use your own exported schema. YOUR_TOKEN');
    assert.deepEqual(await findContentSecrets(root), []);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('rejects standalone and header Basic credentials without exposing either representation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'docs-secret-test-'));
  const decoded = 'test-user:synthetic-private-key-for-unit-test';
  const encoded = Buffer.from(decoded).toString('base64');
  try {
    await writeFile(join(root, 'example.mdx'), `API key\n\`\`\`\n${encoded}\n\`\`\`\nAuthorization: Basic ${encoded.replace(/=+$/, '')}\n`);
    const findings = await findContentSecrets(root);
    assert.deepEqual(findings, [{file: 'example.mdx', line: 3}, {file: 'example.mdx', line: 5}]);
    assert.equal(JSON.stringify(findings).includes(encoded), false);
    assert.equal(JSON.stringify(findings).includes(decoded), false);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('allows credential placeholders and unrelated Base64 content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'docs-secret-test-'));
  try {
    const values = [
      '<PUBLIC_KEY>:<PRIVATE_KEY>',
      Buffer.from('<PUBLIC_KEY>:<PRIVATE_KEY>').toString('base64'),
      Buffer.from('{"description":"not an authentication credential"}').toString('base64'),
      Buffer.from('ordinary encoded documentation text').toString('base64'),
    ];
    await writeFile(join(root, 'example.mdx'), values.join('\n'));
    assert.deepEqual(await findContentSecrets(root), []);
  } finally { await rm(root, {recursive: true, force: true}); }
});

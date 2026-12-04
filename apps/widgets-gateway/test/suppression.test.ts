import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSuppressedRequest, parseSuppressedAccounts } from '../lib/suppression';

const accounts = parseSuppressedAccounts('Example-User:4242, other:7');
const blocked = (path: string) => isSuppressedRequest(new URL(path, 'https://next.ossinsight.io'), accounts);

test('login:id pairs use positive safe integers on every surface', () => {
  assert.deepEqual(accounts, [{ login: 'example-user', id: 4242 }, { login: 'other', id: 7 }]);
  assert.deepEqual(parseSuppressedAccounts(undefined), []);
  assert.deepEqual(parseSuppressedAccounts(''), []);
  assert.deepEqual(parseSuppressedAccounts('sample[bot]:0007'), [{login: 'sample[bot]', id: 7}]);
  for (const invalid of [' ', ',', 'no-id', 'with/space:2', 'name:abc', 'name:0', 'name:-1',
    'name:3:extra', 'name:9007199254740992', 'name:3.5', '', 'a'.repeat(40) + ':3']) {
    assert.throws(() => parseSuppressedAccounts('private-fixture:7,' + invalid),
      {message: 'Invalid SUPPRESSED_GITHUB_ACCOUNTS entry at position 2.'});
  }
});

test('widgets and pages about a suppressed account are blocked', () => {
  assert.equal(blocked('/widgets/official/compose-user-dashboard-stats/thumbnail.png?user_id=4242&image_size=auto'), true);
  assert.equal(blocked('/widgets/official/compose-user-dashboard-stats?user_id=4242'), true);
  assert.equal(blocked('/widgets/official/compose-org-active-contributors/thumbnail.png?owner_id=7&activity=active'), true);
  assert.equal(blocked('/analyze/Example-User'), true);
});

test('other requests are left alone', () => {
  assert.equal(blocked('/widgets/official/compose-user-dashboard-stats/thumbnail.png?user_id=42420'), false);
  assert.equal(blocked('/widgets/official/analyze-repo-stars-history/thumbnail.png?repo_id=4242'), false);
  assert.equal(blocked('/analyze/example-user-2'), false);
  assert.equal(blocked('/widgets'), false);
  assert.equal(isSuppressedRequest(new URL('https://next.ossinsight.io/analyze/example-user'), []), false);
});

test('widget identifiers match their numeric account identity', () => {
  for (const id of ['004242', '4242.0', '4.242e3']) {
    assert.equal(blocked('/widgets/example?user_id=' + id), true);
  }
  assert.equal(blocked('/widgets/example?user_id=4242.1'), false);
});

test('gateway middleware and thumbnail handler reject an invalid list before serving', async () => {
  const previous = process.env.SUPPRESSED_GITHUB_ACCOUNTS;
  process.env.SUPPRESSED_GITHUB_ACCOUNTS = 'private-fixture:7,incomplete';
  try {
    const error = {message: 'Invalid SUPPRESSED_GITHUB_ACCOUNTS entry at position 2.'};
    await assert.rejects(import('../middleware'), error);
    await assert.rejects(import('../api/thumbnail'), error);
  } finally {
    if (previous === undefined) delete process.env.SUPPRESSED_GITHUB_ACCOUNTS;
    else process.env.SUPPRESSED_GITHUB_ACCOUNTS = previous;
  }
});

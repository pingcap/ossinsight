import {enforceSQLPolicy, preparePlaygroundSQL} from '../../src/core/playground/sql-policy';
import {SqlParser} from '../../src/core/playground/playground';

const accounts = [{id: 12345, login: 'private-fixture'}];

test('a repeated source uses a single filtered relation and keeps the scope and original aliases', () => {
  const scoped = new SqlParser('repo', '77', 'SELECT x.id FROM github_events x JOIN github_events y ON x.id = y.id').sqlify();
  const {sql, values} = preparePlaygroundSQL(scoped, accounts);
  expect(sql.match(/ossinsight_visible_github_events AS \(SELECT/g)).toHaveLength(1);
  expect(sql).toContain('77');
  expect(sql).not.toMatch(/private-fixture|12345/);
  expect(values).toEqual(['12345', 'private-fixture']);
});

test('the empty list preserves ordinary SQL and a constant query needs no private bindings', () => {
  const query = 'SELECT github_users.login FROM github_users';
  expect(preparePlaygroundSQL(query, [])).toEqual({sql: enforceSQLPolicy(query), values: []});
  expect(preparePlaygroundSQL("SELECT '?' AS punctuation", accounts).values).toEqual([]);
});

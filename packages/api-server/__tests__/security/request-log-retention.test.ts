import {maintenanceURL, readOptions} from '../../src/cmd/prune-request-logs';

const args = ['--table', 'stats_api_requests', '--database', 'statistics', '--before', '2024-02-29'];

test('defaults to a single read-only preview and accepts an explicit bounded apply', () => {
  expect(readOptions(args)).toEqual({table: 'stats_api_requests', database: 'statistics', before: '2024-02-29', limit: 250, apply: false});
  expect(readOptions([...args, '--limit', '1000', '--apply'])).toMatchObject({limit: 1000, apply: true});
});
test.each(['0', '-1', '1.5', '1001'])('rejects invalid row limit %s', value => {
  expect(() => readOptions([...args, '--limit', value])).toThrow();
});
test.each(['2025-02-29', '2024-13-01', '2024-02-30', '2024-01-01T10:00:00Z'])('rejects invalid cutoff %s', date => {
  expect(() => readOptions([...args.slice(0, -1), date])).toThrow();
});
test('requires one known table and an expected schema', () => {
  expect(() => readOptions(['--before', '2020-01-01'])).toThrow();
  expect(() => readOptions(['--table', 'collections', ...args.slice(2)])).toThrow();
  expect(() => readOptions(args.filter(value => !['--database', 'statistics'].includes(value)))).toThrow();
});
test('requires a dedicated account, verifies remote TLS and limits connection options', () => {
  const url = 'mysql://maintenance:fixture@db.example.test/statistics';
  expect(JSON.parse(new URL(maintenanceURL(url)).searchParams.get('ssl')!)).toMatchObject({verifyIdentity: true, rejectUnauthorized: true});
  for (const invalid of ['', url.replace('maintenance', 'root'), url + '?debug=true', url + '?ssl=false']) {
    expect(() => maintenanceURL(invalid)).toThrow();
  }
});

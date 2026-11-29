import {GET} from '../../app/llms.txt/route';
import {ARCHIVED_LLMS_TXT, isArchiveMode} from '../site-mode';
import {listCollections} from '../server/internal-api';
import {withRequestAudit} from '../server/route-audit';

jest.mock('../server/route-audit', () => ({
  withRequestAudit: jest.fn((_route: string, handler: unknown) => handler),
}));
jest.mock('../server/internal-api', () => ({listCollections: jest.fn()}));
jest.mock('../site-mode', () => ({
  ...jest.requireActual('../site-mode'),
  isArchiveMode: jest.fn(),
}));

test('the audited short export serves static archive text without looking up collections', async () => {
  jest.mocked(isArchiveMode).mockReturnValue(true);
  const response = await GET(new Request('https://example.test/llms.txt'));

  expect(withRequestAudit).toHaveBeenCalledWith('GET /llms.txt', expect.any(Function));
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(ARCHIVED_LLMS_TXT);
  expect(listCollections).not.toHaveBeenCalled();
});

test('the live short export still renders the collection response', async () => {
  jest.mocked(isArchiveMode).mockReturnValue(false);
  jest.mocked(listCollections).mockResolvedValue([]);

  const response = await GET(new Request('https://example.test/llms.txt'));
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('OSSInsight');
  expect(listCollections).toHaveBeenCalledTimes(1);
});

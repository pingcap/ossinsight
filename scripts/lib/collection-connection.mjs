import { secureDatabaseURL } from '../../packages/types/src/database-url.ts';

export function collectionConnectionOptions(env) {
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error('Collection publishing requires TLS certificate verification.');
  }
  const url = secureDatabaseURL(env.DATABASE_URL, true);
  const database = env.OSSINSIGHT_DATABASE || 'gharchive_dev';
  let urlDatabase;
  try {
    urlDatabase = decodeURIComponent(new URL(url).pathname.slice(1));
  } catch {
    throw new Error('Invalid database name in the collection connection URL.');
  }
  if (urlDatabase !== database) {
    throw new Error('The database in DATABASE_URL must match the collection target.');
  }
  return { url, database };
}

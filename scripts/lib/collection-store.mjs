import { createRequire } from 'node:module';

const requireRuntime = createRequire(new URL('../../ops/collection-sync/package.json', import.meta.url));
const { parseDocument } = requireRuntime('yaml');

export function parseCollectionYaml(source, expectedId) {
  const document = parseDocument(source, { prettyErrors: false });
  if (document.errors.length || document.warnings.length) {
    throw new Error('Invalid collection YAML for collection ' + expectedId);
  }
  const collection = document.toJS();
  validateCollection(collection, expectedId);
  return collection;
}

function id(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value))) {
    throw new Error('Invalid numeric ID');
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error('Invalid numeric ID');
  return number;
}

// The serverless driver's placeholders use client-side escaping. Hex-encode text
// before binding so both ordinary SQL mode and NO_BACKSLASH_ESCAPES are safe.
function text(value) {
  if (typeof value !== 'string') throw new Error('Expected text');
  return Buffer.from(value, 'utf8').toString('hex');
}

export function isRepositoryName(name) {
  if (typeof name !== 'string' || name.trim() !== name) return false;
  const [owner, repo, extra] = name.split('/');
  return extra === undefined && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner) &&
    Boolean(repo) && /^[A-Za-z0-9_.-]{1,100}$/.test(repo) && repo !== '.' && repo !== '..';
}

export function validateCollection(collection, expectedId) {
  if (!collection || typeof collection !== 'object' || Array.isArray(collection)) throw new Error('Expected a collection mapping');
  if (id(collection.id) !== id(expectedId)) throw new Error('Collection ID does not match its filename');
  if (typeof collection.name !== 'string' || !collection.name.length || collection.name.length > 200 || /[\x00-\x1f\x7f]/.test(collection.name)) {
    throw new Error('Invalid collection name');
  }
  if (!Array.isArray(collection.items) || collection.items.length === 0 || collection.items.length > 10000 || !collection.items.every(isRepositoryName)) {
    throw new Error('Invalid repository list for collection ' + expectedId);
  }
}

export function collectionStore(db) {
  return {
    get: collectionId => db.execute('SELECT id, name FROM collections WHERE id = ?', [id(collectionId)]),
    items: collectionId => db.execute('SELECT repo_id, repo_name FROM collection_items WHERE collection_id = ? ORDER BY repo_name', [id(collectionId)]),
    create: (collectionId, name) => db.execute('INSERT INTO collections (id, name, public) VALUES (?, CONVERT(UNHEX(?) USING utf8mb4), 0)', [id(collectionId), text(name)]),
    remove: (collectionId, name) => db.execute('DELETE FROM collection_items WHERE collection_id = ? AND repo_name = CONVERT(UNHEX(?) USING utf8mb4)', [id(collectionId), text(name)]),
    lookup: name => db.execute('SELECT repo_id FROM github_events WHERE repo_name = CONVERT(UNHEX(?) USING utf8mb4) AND repo_id IS NOT NULL AND repo_id != 0 ORDER BY id DESC LIMIT 1', [text(name)]),
    add: (collectionId, name, repoId) => db.execute('INSERT INTO collection_items (collection_id, repo_name, repo_id) VALUES (?, CONVERT(UNHEX(?) USING utf8mb4), ?)', [id(collectionId), text(name), id(repoId)]),
  };
}

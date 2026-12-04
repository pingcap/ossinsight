import {lstat, readdir, readFile, realpath} from 'node:fs/promises';
import {dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export async function findContentSecrets(root) {
  const findings = [];
  if (!(await lstat(root)).isDirectory()) {
    return [{file: '.', reason: 'Expected a regular directory'}];
  }
  async function visit(directory) {
    for (const entry of await readdir(directory, {withFileTypes: true})) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) { await visit(file); continue; }
      if (!entry.isFile()) {
        findings.push({file: relative(root, file), reason: 'Unsupported documentation entry'});
        continue;
      }
      // Next serves static files verbatim. Match the ASCII signatures in every
      // file, including extensionless assets and binary metadata.
      const content = await readFile(file, 'latin1');
      const pattern = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{20,}\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g;
      for (const match of content.matchAll(pattern)) {
        findings.push({file: relative(root, file), line: content.slice(0, match.index).split('\n').length});
      }
      // Basic credentials can be published as a standalone Base64 code block,
      // without an Authorization header. Decode candidates only in memory and
      // report their location, never the encoded or decoded credential.
      const encodedPattern = /(?<![A-Za-z0-9+/=])[A-Za-z0-9+/]{32,512}={0,2}(?![A-Za-z0-9+/=])/g;
      for (const match of content.matchAll(encodedPattern)) {
        const decoded = Buffer.from(match[0], 'base64');
        if (decoded.toString('base64').replace(/=+$/, '') !== match[0].replace(/=+$/, '')) continue;
        if (!/^[A-Za-z0-9_.@-]{6,128}:[\x21-\x7e]{16,128}$/.test(decoded.toString('utf8'))) continue;
        findings.push({file: relative(root, file), line: content.slice(0, match.index).split('\n').length});
      }
    }
  }
  await visit(root);
  return findings;
}

if (process.argv[1] && await realpath(process.argv[1]).catch(() => null) === fileURLToPath(import.meta.url)) {
  const docs = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  for (const tree of ['content', 'legacy-content', 'public']) {
    const findings = await findContentSecrets(join(docs, tree));
    for (const finding of findings) {
      const path = `${tree}/${finding.file}`;
      console.error(finding.reason ? `${finding.reason}: ${path}` : `Credential-like content rejected: ${path}:${finding.line}`);
    }
    if (findings.length) process.exitCode = 1;
  }
  if (!process.exitCode) console.log('Public documentation content credential check passed.');
}

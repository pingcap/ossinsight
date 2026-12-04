// The standalone widget deployment includes a byte-identical copy of this module.
// The widget workflow checks it against packages/types/src/github-account-list.ts.
export const loginPattern = /^(?:[A-Za-z0-9][A-Za-z0-9-]{0,38}|[A-Za-z0-9][A-Za-z0-9-]{0,63}\[bot\])$/;

export interface SuppressedAccount {
  login: string;
  id: number;
}

/** Parse the whole private list before publishing any of its rules. */
export function parseSuppressedAccounts(value: string | undefined): SuppressedAccount[] {
  if (value === undefined || value === '') return [];
  return value.split(',').map((entry, index) => {
    const parts = entry.trim().split(':');
    const [rawLogin, rawId] = parts;
    const login = rawLogin.toLowerCase();
    const id = Number(rawId);
    if (parts.length !== 2 || !loginPattern.test(login) || !/^[0-9]+$/.test(rawId) ||
        !Number.isSafeInteger(id) || id <= 0) {
      throw new Error(`Invalid SUPPRESSED_GITHUB_ACCOUNTS entry at position ${index + 1}.`);
    }
    return {login, id};
  });
}

import {createHmac} from 'node:crypto';

export const secret = 'synthetic-audience-isolation-secret-'.repeat(2);
export const audience = 'https://api.example.test/ossinsight';
export const issuer = 'https://tenant.example.test/';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
export function signed(payload: object) {
  const data = `${encode({alg: 'HS256'})}.${encode(payload)}`;
  return `${data}.${createHmac('sha256', secret).update(data).digest('base64url')}`;
}

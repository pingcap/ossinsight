import {accountStatusFixture} from '../helpers/account-status';
import Fastify from 'fastify';
import fp from 'fastify-plugin';
import {audience, issuer, secret, signed} from '../helpers/auth0-token';
import auth0 from '../../src/plugins/auth/auth0';
import {registerRequestAudit} from '../../src/utils/http/request-audit';
import fastifyEnv from '@fastify/env';
import {APIServerEnvSchema} from '../../src/env';

const claims = () => ({sub: 'github|17', iss: issuer, aud: audience, azp: 'web-client', exp: Math.floor(Date.now() / 1000) + 60});

async function server(expectedAudience: string | null = audience, mode?: 'jwks' | 'hs256') {
  const app = Fastify();
  app.decorate('config', {AUTH0_SIGNING_MODE: mode, AUTH0_SECRET: secret, AUTH0_DOMAIN: issuer,
    AUTH0_AUDIENCE: expectedAudience ?? undefined, AUTH0_ALLOWED_CLIENT_IDS: ['web-client']});
  await app.register(fp(async () => {}, {name: '@fastify/env'}));
  registerRequestAudit(app);
  await app.register(accountStatusFixture);
  await app.register(auth0);
  app.get('/private', {preValidation: app.authenticate}, async request => ({actor: request.securityActor}));
  app.get('/public', async () => ({ok: true}));
  return app;
}

test('a valid signature alone cannot authenticate a token for another audience, issuer or client', async () => {
  const app = await server(audience, 'hs256');
  const mutations = [
    {aud: undefined}, {aud: 'different-api'}, {aud: audience + '/other'}, {aud: []},
    {aud: [issuer + 'userinfo']}, {aud: {audience}}, {aud: [audience, 7]},
    {azp: undefined}, {azp: 'unrelated-client'}, {exp: undefined}, {iss: 'https://other-tenant.example.test/'},
  ];
  try {
    for (const mutation of mutations) {
      const response = await app.inject({url: '/private', headers: {authorization: `Bearer ${signed({...claims(), ...mutation})}`}});
      expect(response.statusCode).toBe(401);
      expect(response.body).not.toContain('auth0:github|17');
    }
    for (const aud of [audience, [audience, issuer + 'userinfo']]) {
      const response = await app.inject({url: '/private', headers: {authorization: `Bearer ${signed({...claims(), aud})}`}});
      expect(response.statusCode).toBe(200);
      expect(response.json().actor).toBe('auth0:github|17');
    }
  } finally {await app.close();}
});

test('missing audience configuration fails closed without disabling anonymous analytics', async () => {
  const app = await server(null, 'hs256');
  try {
    expect((await app.inject('/public')).statusCode).toBe(200);
    const response = await app.inject({url: '/private', headers: {authorization: `Bearer ${signed(claims())}`}});
    expect(response.statusCode).toBe(503);
  } finally {await app.close();}
});

test.each([issuer + 'api/v2/', issuer + 'userinfo'])('the Auth0 service audience %s cannot be reused as our API audience', async value => {
  await expect(server(value)).rejects.toThrow('AUTH0_AUDIENCE must identify this API');
});

test.each([undefined, 'web-client,second-client'])('the real environment loader requires approved clients for authentication (%s)', async clientIds => {
  const app = Fastify();
  await app.register(fastifyEnv, {confKey: 'config', schema: APIServerEnvSchema, dotenv: false,
    data: {DATABASE_URL: 'mysql://test:test@localhost/test', REDIS_URL: 'redis://localhost', GITHUB_ACCESS_TOKENS: '',
      AUTH0_SIGNING_MODE: 'hs256', AUTH0_SECRET: secret, AUTH0_DOMAIN: issuer, AUTH0_AUDIENCE: audience,
      ...(clientIds ? {AUTH0_ALLOWED_CLIENT_IDS: clientIds} : {})}});
  registerRequestAudit(app);
  try {
    await app.register(accountStatusFixture);
    await app.register(auth0);
    app.get('/private', {preValidation: app.authenticate}, async () => ({ok: true}));
    const response = await app.inject({url: '/private', headers: {authorization: `Bearer ${signed(claims())}`}});
    expect(response.statusCode).toBe(clientIds ? 200 : 503);
    if (clientIds) expect(app.config.AUTH0_ALLOWED_CLIENT_IDS).toEqual(['web-client', 'second-client']);
  } finally {await app.close();}
});

test('a configured symmetric key alone does not select HS256 verification', async () => {
  const app = await server();
  try {
    const token = signed(claims());
    const response = await app.inject({url: '/private', headers: {authorization: `Bearer ${token}`}});
    expect(response.statusCode).toBe(401);
    expect((await app.inject('/public')).statusCode).toBe(200);
  } finally { await app.close(); }
});

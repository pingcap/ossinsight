import fp from 'fastify-plugin';

export const accountStatusFixture = fp(async app => {
  app.decorate('userService', {checkAccountStatus: async () => {}} as any);
}, {name: '@ossinsight/user-service'});

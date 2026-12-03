import { githubLoginSchema } from '@ossinsight/types';
import { FastifyPluginAsync } from 'fastify';

interface IParams {
  username: string;
}

export const schema = {
  params: {
    type: 'object',
    required: ['username'],
    properties: {
      username: {
        ...githubLoginSchema,
        description: 'The username of the user.',
      }
    }
  }
}

const root: FastifyPluginAsync = async (app, opts): Promise<void> => {
  app.get<{
    Params: IParams;
  }>('/', { schema }, async function (req, reply) {
    const res = await app.githubService.getUserByUsername(req.params.username, req.ip);
    reply.send(res);
  })
}

export default root;

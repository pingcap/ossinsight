import { githubOwnerSchema, githubRepositorySchema } from '@ossinsight/types';
import { FastifyPluginAsync } from 'fastify';

interface IParams {
  owner: string;
  repo: string;
}

export const schema = {
  params: {
    type: 'object',
    required: ['owner', 'repo'],
    properties: {
      owner: {
        ...githubOwnerSchema,
        description: 'The owner of the repo.',
      },
      repo: {
        ...githubRepositorySchema,
        description: 'The name of the repo.',
      }
    }
  }
}

const root: FastifyPluginAsync = async (app, opts): Promise<void> => {
  app.get<{
    Params: IParams;
  }>('/', { schema }, async function (req, reply) {
    const res = await app.githubService.getRepoByName(req.params.owner, req.params.repo, req.ip);
    reply.send(res);
  })
}

export default root;

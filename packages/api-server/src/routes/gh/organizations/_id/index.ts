import { githubIdSchema } from '@ossinsight/types';
import { FastifyPluginAsync } from 'fastify';

interface IParams {
  id: number;
}

export const schema = {
  params: {
    type: 'object',
    required: ['id'],
    properties: {
      id: {
        ...githubIdSchema,
        description: 'The id of the organization.',
      }
    }
  }
}

const root: FastifyPluginAsync = async (app, opts): Promise<void> => {
  app.get<{
    Params: IParams;
  }>('/', { schema }, async function (req, reply) {
    const res = await app.githubService.getOrganizationByID(req.params.id, req.ip);
    reply.send(res);
  })
}

export default root;

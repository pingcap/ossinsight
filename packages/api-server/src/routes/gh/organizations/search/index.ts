import { FastifyPluginAsync } from 'fastify';
import {githubSearchKeywordSchema} from '../../../../utils/github-public';
import {UserType} from "../../../../plugins/services/github-service";

interface IQueryString {
  keyword: string;
}

export const schema = {
  querystring: {
    type: 'object',
    required: ['keyword'],
    properties: {
      keyword: {
        ...githubSearchKeywordSchema,
        description: 'The keyword to search users.',
      }
    }
  }
}

const root: FastifyPluginAsync = async (app, opts): Promise<void> => {
  app.get<{
    Querystring: IQueryString;
  }>('/', { schema }, async function (req, reply) {
    const res = await app.githubService.searchUsers(req.query.keyword, UserType.ORG, req.ip);
    reply.send(res);
  })
}

export default root;

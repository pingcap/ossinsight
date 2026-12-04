import { githubOwnerSchema, githubRepositorySchema } from '@ossinsight/types';
import {FastifyPluginAsyncJsonSchemaToTs} from "@fastify/type-provider-json-schema-to-ts";

export interface IParams {
    owner: string;
    repo: string;
}

export const params = {
    type: 'object',
    required: ['owner', 'repo'],
    properties: {
        owner: {
            ...githubOwnerSchema,
            description: 'The login of the repository\'s owner, for example, `pingcap` is the `owner` part of `pingcap/tidb` repository.'
        },
        repo: {
            ...githubRepositorySchema,
            description: 'The repo name of the repository, for example, `tidb` is the `repo` part of `pingcap/tidb` repository.'
        },
    }
} as const;

const schema = {
    description: 'Subscribe the repository updates',
    params
};

const root: FastifyPluginAsyncJsonSchemaToTs = async (app, opts): Promise<void> => {
    app.put<{
        Params: IParams;
    }>('/', {
        preValidation: app.authenticate,
        schema: schema
    }, async function (req, reply) {
        const userId = await app.userService.getUserIdOrCreate(req);
        const { owner, repo } = req.params;
        await app.repoService.subscribeRepo(userId, owner, repo);
        reply.send();
    })
}

export default root;

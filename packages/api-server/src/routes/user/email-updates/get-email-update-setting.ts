import {FastifyPluginAsyncJsonSchemaToTs} from "@fastify/type-provider-json-schema-to-ts/index";

const schema = {
    description: 'Get email updates setting',
    tags: ['user'],
    response: {
        200: {
            type: 'object',
            description: 'OK',
            properties: {
                emailGetUpdates: {
                    type: 'boolean',
                }
            }
        }
    }
}

const root: FastifyPluginAsyncJsonSchemaToTs = async (app, opts): Promise<void> => {
    app.get('/', {
        preValidation: app.authenticate,
        schema
    }, async function (req, reply) {
        const userId = await app.userService.getUserIdOrCreate(req);
        const res = await app.userService.getEmailUpdates(userId);
        reply.send(res);
    });
}

export default root;

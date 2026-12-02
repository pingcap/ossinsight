import {FastifyPluginAsyncJsonSchemaToTs} from "@fastify/type-provider-json-schema-to-ts";

export const GENERATE_SQL_USED_HEADER = "x-playground-generate-sql-used";
export const GENERATE_SQL_LIMIT_HEADER = "x-playground-generate-sql-limit";

const root: FastifyPluginAsyncJsonSchemaToTs = async (app): Promise<void> => {
  app.get('/', {
    preValidation: app.authenticate
  }, async function (req, reply) {
    const { playgroundService } = app;
    const userId = await app.userService.getUserIdOrCreate(req);

    const used = await playgroundService.countTodayQuestionRequests(userId, false);
    const limit = await playgroundService.dailyQuestionLimit(userId, app.config.PLAYGROUND_DAILY_QUESTIONS_LIMIT);

    reply.status(200).send({
      limit,
      used,
    });
  });
}

export default root;
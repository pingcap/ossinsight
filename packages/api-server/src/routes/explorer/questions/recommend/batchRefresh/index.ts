import {FastifyPluginAsyncJsonSchemaToTs} from "@fastify/type-provider-json-schema-to-ts";

const schema = {
  summary: 'Refresh recommend questions',
  description: 'Refresh recommended questions in batch.',
  tags: ['explorer']
};

export const refreshRecommendQuestionsHandler: FastifyPluginAsyncJsonSchemaToTs = async (app): Promise<void> => {
  app.post('/', {
    schema,
    preValidation: app.authenticate
  }, async function (req, reply) {
    // Only trusted users can trigger this.
    const userId = await app.userService.getUserIdOrCreate(req);
    await app.explorerService.checkIfTrustedUsersOrError(userId);

    const result = await app.explorerService.refreshRecommendQuestions({userId, requestId: req.id});
    if ('completion' in result) {
      void result.completion.catch(() => {
        app.log.error({event: 'explorer_batch_failed', actor: `user:${userId}`, requestId: req.id, batchJobId: result.batchJobId});
      });
    }
    reply.status(200).send({
      message: result.status === 'started' ? 'Trigger success.' : 'Previous refresh result.',
      batchJobId: result.batchJobId, status: result.status,
    });
  });
}

export default refreshRecommendQuestionsHandler;

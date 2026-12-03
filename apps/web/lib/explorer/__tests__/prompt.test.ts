import { explorerPlanningPrompt } from '../prompt';

test('the SDK receives the question and planning rules in separate roles', () => {
  const question = 'How many pull requests did this repository receive last month?';
  const message = explorerPlanningPrompt(question);
  expect(message.prompt).toBe(question);
  expect(message.system).toContain('SQL guardrails');
  expect(message.system).not.toContain(question);
  expect(explorerPlanningPrompt('Count GitHub repositories.').system).toBe(message.system);
});

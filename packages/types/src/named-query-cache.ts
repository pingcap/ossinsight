/** The v3 persisted cache identity is shared by the prefetch producer and web reader. */
export function namedQueryCacheInput(environment: string, source: unknown, type: string, name: string,
  config: object, template: string, parameterDigest: string, arrayRows: boolean) {
  return JSON.stringify([environment, source, type, name, config, template, parameterDigest, arrayRows]);
}

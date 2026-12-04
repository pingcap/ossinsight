import type { QuerySchema } from '@ossinsight/types';

/** Web templates use the catalog's execution policy and allow numeric legacy placeholders. */
export interface EndpointConfig extends Partial<Pick<QuerySchema,
  'name' | 'public' | 'deprecated' | 'description' | 'cacheHours' | 'cacheProvider' | 'onlyFromCache' | 'engine'>> {
  params: Params[];
}
export interface Params {
  /**
   * URL Search param name for the query.
   */
  name: string;
  /**
   * Param description for documentation. If undefined, value in param-descriptions.json would be taken as default
   */
  description?: string;
  /**
   * Define substring in the query sql template. Replacing uses `String.replaceAll`.
   */
  replaces?: string | number;
  /**
   * Define the parameter type.
   */
  type?: "array" | "string" | "number" | "boolean" | "integer";
  /**
   * Define the array item type.
   */
  itemType?: "string" | "number" | "boolean" | "integer";
  /**
   * Define the max array length.
   */
  maxArrayLength?: number;
  minimum?: number;
  maximum?: number;
  /**
   * Map incoming parameter value to a replacement template.
   */
  template?: {
    [k: string]: string;
  };
  /**
   * Default input value.
   */
  default?: string | number;
  /**
   * Enums for prefetching and validating, default is no prefetching and validating.
   */
  enums?: string | string[];
  /**
   * Regular expression for validating parameter value.
   */
  pattern?: string;
}

/**
 * Forge entrypoint for Decision Trail.
 *
 * Manifest wiring:
 *   function resolver    -> handler          (Custom UI issue panel resolver)
 *   function act-get     -> getTrail         (rovo:action get-decision-trail, MCP tool)
 *   function act-search  -> searchDecisions  (rovo:action search-decisions, MCP tool)
 *   function act-record  -> recordDecision   (rovo:action record-decision, MCP tool)
 */

import ResolverModule from '@forge/resolver';
import { createHandlers } from './handlers.js';
import { createForgeAdapters } from './forgeAdapters.js';

// esbuild (Forge) and Node ESM expose the CommonJS default export differently.
const Resolver = ResolverModule?.default ?? ResolverModule;

const adapters = createForgeAdapters();
const handlers = createHandlers({ adapters });

const resolver = new Resolver();
for (const [functionKey, callback] of Object.entries(handlers.resolverMethods)) {
  resolver.define(functionKey, callback);
}

/** Custom UI resolver definitions (manifest handler: index.handler). */
export const handler = resolver.getDefinitions();

/** Rovo action / MCP tool handlers (payload, context) -> JSON object. */
export async function getTrail(payload, context) {
  return handlers.getTrail(payload, context);
}

export async function searchDecisions(payload, context) {
  return handlers.searchDecisions(payload, context);
}

export async function recordDecision(payload, context) {
  return handlers.recordDecision(payload, context);
}

export async function loadDemoData(payload, context) {
  return handlers.loadDemoData(payload, context);
}

export { handlers, adapters };

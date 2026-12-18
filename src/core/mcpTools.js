/**
 * MCP tool contracts for Decision Trail.
 *
 * The Forge `rovo:mcp` module exposes the same action keys that Rovo uses:
 *   get-decision-trail  -> tool get_decision_trail
 *   search-decisions    -> tool search_decisions
 *   record-decision     -> tool record_decision
 *
 * This module supplies the JSON Schemas, argument validation, and the
 * CallToolResult envelope used by MCP-compatible clients (Claude Code, Cursor,
 * Rovo Studio custom agents). The network transport is Atlassian's rovo:mcp
 * endpoint (https://mcp.atlassian.com/forge/<appId>), so no server is needed here.
 */

export const MCP_TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'get_decision_trail',
    actionKey: 'get-decision-trail',
    title: 'Get decision trail',
    description:
      'Return the chronological decision trail for a Jira issue: date, one-line decision, rationale, source link, people, a 30-second summary, and who else knows.',
    inputSchema: {
      type: 'object',
      properties: {
        issueKey: {
          type: 'string',
          description: 'Jira issue key such as PAY-412.'
        }
      },
      required: ['issueKey'],
      additionalProperties: false
    }
  },
  {
    name: 'search_decisions',
    actionKey: 'search-decisions',
    title: 'Search decisions',
    description:
      'Search decisions recorded in Jira issues, comments, and Confluence pages. Returns matching decisions with issue key, date, source link, and rationale.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Words describing the decision to look for, for example "queue service".'
        },
        limit: {
          type: 'integer',
          description: 'Maximum number of results (1-50). Defaults to 10.',
          minimum: 1,
          maximum: 50
        }
      },
      required: ['query'],
      additionalProperties: false
    }
  },
  {
    name: 'record_decision',
    actionKey: 'record-decision',
    title: 'Record decision',
    description:
      'Record a decision on a Jira issue as a structured [decision] comment (and an issue entity property) so it appears in the issue decision trail immediately.',
    inputSchema: {
      type: 'object',
      properties: {
        issueKey: {
          type: 'string',
          description: 'Jira issue key to record the decision on, such as PAY-412.'
        },
        decision: {
          type: 'string',
          description: 'One-line decision statement (maximum 300 characters).'
        },
        rationale: {
          type: 'string',
          description: 'Optional reason or trade-off behind the decision (maximum 2000 characters).'
        }
      },
      required: ['issueKey', 'decision'],
      additionalProperties: false
    }
  }
]);

const NAME_LOOKUP = new Map();
for (const definition of MCP_TOOL_DEFINITIONS) {
  NAME_LOOKUP.set(definition.name, definition);
  NAME_LOOKUP.set(definition.actionKey, definition);
  NAME_LOOKUP.set(definition.actionKey.replace(/-/g, '_'), definition);
  NAME_LOOKUP.set(definition.actionKey.replace(/_/g, '-'), definition);
}

/**
 * @param {string} name
 */
export function resolveToolDefinition(name) {
  return NAME_LOOKUP.get(String(name ?? '').trim()) ?? null;
}

function errorResult(message) {
  return {
    content: [{ type: 'text', text: String(message) }],
    isError: true
  };
}

function validateArgs(schema, args) {
  if (args == null || typeof args !== 'object' || Array.isArray(args)) {
    return 'Tool arguments must be a JSON object.';
  }
  for (const required of schema.required ?? []) {
    const value = args[required];
    if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
      return `Missing required input "${required}".`;
    }
  }
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null) continue;
    const property = schema.properties?.[key];
    if (!property) {
      return `Unknown input "${key}". Allowed inputs: ${Object.keys(schema.properties ?? {}).join(', ')}.`;
    }
    if (property.type === 'string' && typeof value !== 'string') {
      return `Input "${key}" must be a string.`;
    }
    if (property.type === 'integer' && (!Number.isInteger(value) || typeof value !== 'number')) {
      return `Input "${key}" must be an integer.`;
    }
    if (property.type === 'integer' && property.minimum != null && value < property.minimum) {
      return `Input "${key}" must be at least ${property.minimum}.`;
    }
    if (property.type === 'integer' && property.maximum != null && value > property.maximum) {
      return `Input "${key}" must be at most ${property.maximum}.`;
    }
  }
  return null;
}

/**
 * Create an MCP tool dispatcher around the shared handlers.
 * @param {{
 *   getTrail: (payload: object, context?: object) => Promise<any>,
 *   searchDecisions: (payload: object, context?: object) => Promise<any>,
 *   recordDecision: (payload: object, context?: object) => Promise<any>
 * }} handlers
 */
export function createMcpToolset({ getTrail, searchDecisions, recordDecision }) {
  return {
    /** List tools in the JSON shape returned by MCP `tools/list`. */
    listTools() {
      return MCP_TOOL_DEFINITIONS.map(({ name, description, inputSchema }) => ({
        name,
        description,
        inputSchema
      }));
    },

    /**
     * Invoke a tool and return an MCP CallToolResult.
     * @param {string} name Tool name (snake_case or the manifest action key).
     * @param {object} [args]
     * @param {object} [context] Invocation context (accountId, cloudId, ...)
     */
    async callTool(name, args = {}, context = {}) {
      const definition = resolveToolDefinition(name);
      if (!definition) {
        return errorResult(
          `Unknown Decision Trail tool "${name}". Available tools: ${MCP_TOOL_DEFINITIONS.map((tool) => tool.name).join(', ')}.`
        );
      }

      const validationError = validateArgs(definition.inputSchema, args);
      if (validationError) return errorResult(validationError);

      try {
        let result;
        switch (definition.name) {
          case 'get_decision_trail':
            result = await getTrail({ issueKey: args.issueKey }, context);
            break;
          case 'search_decisions':
            result = await searchDecisions(
              { query: args.query, ...(args.limit != null ? { limit: args.limit } : {}) },
              context
            );
            break;
          case 'record_decision':
            result = await recordDecision(
              {
                issueKey: args.issueKey,
                decision: args.decision,
                ...(args.rationale != null ? { rationale: args.rationale } : {})
              },
              context
            );
            break;
          default:
            return errorResult(`Tool "${definition.name}" is not implemented.`);
        }

        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result,
          isError: false
        };
      } catch (error) {
        return errorResult(error?.message || String(error));
      }
    }
  };
}

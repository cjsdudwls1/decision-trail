import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

import { MCP_TOOL_DEFINITIONS } from '../src/core/mcpTools.js';
import * as indexModule from '../src/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath) => readFileSync(path.join(ROOT, relativePath), 'utf8');
const exists = (relativePath) => existsSync(path.join(ROOT, relativePath));

const manifest = parseYaml(read('manifest.yml'));
const packageJson = JSON.parse(read('package.json'));

function walkFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.forge') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full));
    else results.push(full);
  }
  return results;
}

test('manifest parses and declares the Forge app basics', () => {
  assert.equal(typeof manifest, 'object');
  assert.match(manifest.app.id, /^ari:cloud:ecosystem::app\//);
  assert.equal(manifest.app.name, undefined, 'forge lint rejects app.name');
  assert.ok(['nodejs22.x', 'nodejs24.x', 'nodejs26.x'].includes(manifest.app.runtime.name));
  assert.ok(manifest.app.runtime.memoryMB >= 128 && manifest.app.runtime.memoryMB <= 1024);
  assert.ok(['arm64', 'x86_64'].includes(manifest.app.runtime.architecture));

  // app.rovo metadata is required when rovo:skill or rovo:mcp is defined.
  const rovo = manifest.app.rovo;
  assert.ok(rovo);
  assert.ok(rovo.tag.length > 0 && rovo.tag.length <= 8);
  assert.ok(rovo.description.length > 0 && rovo.description.length <= 100);
  assert.ok(Array.isArray(rovo.keywords) && rovo.keywords.length > 0);
  assert.ok(rovo.keywords.join('').length <= 50, 'combined keyword length must be <= 50');
});

test('Jira issue panel points at the static Custom UI resources', () => {
  const panels = manifest.modules['jira:issuePanel'];
  assert.equal(panels.length, 1);
  const panel = panels[0];
  assert.equal(panel.key, 'dt-panel');
  assert.equal(panel.resource, 'main');
  assert.equal(panel.resolver.function, 'resolver');
  assert.equal(panel.title, 'Decision Trail');
  assert.equal(panel.icon, 'resource:main;icon.svg');

  const resource = manifest.resources.find((item) => item.key === 'main');
  assert.ok(resource);
  assert.equal(resource.path, 'static/panel');

  for (const file of [
    'static/panel/index.html',
    'static/panel/styles.css',
    'static/panel/app.bundle.js',
    'static/panel/icon.svg',
    'static/panel/src/app.js'
  ]) {
    assert.ok(exists(file), `missing ${file}`);
    assert.ok(statSync(path.join(ROOT, file)).size > 50, `${file} looks empty`);
  }

  const html = read('static/panel/index.html');
  assert.match(html, /src="\.\/app\.bundle\.js"/);
  assert.match(html, /href="\.\/styles\.css"/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i, 'no inline scripts');

  const bundle = read('static/panel/app.bundle.js');
  assert.ok(bundle.length > 10_000, 'panel bundle should include @forge/bridge');
  for (const method of ['getTrail', 'recordDecision', 'loadDemoData']) {
    assert.ok(bundle.includes(method), `panel bundle should call resolver method ${method}`);
  }
  // The panel renders untrusted Jira/Confluence text through DOM text nodes.
  const appSource = read('static/panel/src/app.js');
  assert.doesNotMatch(appSource, /innerHTML\s*=/);
  assert.doesNotMatch(appSource, /outerHTML\s*=/);
});

test('every manifest function handler exists in src/index.js', () => {
  const functions = manifest.modules.function;
  assert.ok(Array.isArray(functions) && functions.length >= 4);
  const keys = functions.map((item) => item.key);
  assert.equal(new Set(keys).size, keys.length, 'function keys must be unique');
  assert.ok(keys.includes('resolver'));

  for (const fn of functions) {
    assert.ok(fn.handler.startsWith('index.'), `handler should be in index.js: ${fn.handler}`);
    const exportName = fn.handler.split('.')[1];
    assert.equal(typeof indexModule[exportName], 'function', `index.js must export ${exportName}`);
  }
});

test('Rovo actions map to functions and declare typed inputs', () => {
  const actions = manifest.modules.action;
  assert.equal(actions.length, 3);
  const actionKeys = actions.map((action) => action.key);
  assert.deepEqual(actionKeys, ['get-decision-trail', 'search-decisions', 'record-decision']);

  const functionKeys = manifest.modules.function.map((item) => item.key);
  for (const action of actions) {
    assert.ok(functionKeys.includes(action.function), `action ${action.key} references missing function ${action.function}`);
    assert.ok(['GET', 'CREATE', 'UPDATE', 'DELETE', 'TRIGGER'].includes(action.actionVerb));
    assert.ok(action.name && action.name.length <= 60);
    assert.ok(action.description && action.description.length > 30);
    assert.ok(action.inputs && Object.keys(action.inputs).length >= 1);
    for (const input of Object.values(action.inputs)) {
      assert.ok(input.title);
      assert.ok(['string', 'integer', 'number', 'boolean'].includes(input.type));
      assert.equal(typeof input.required, 'boolean');
      assert.ok(input.description);
    }
  }

  const find = (key) => actions.find((action) => action.key === key);
  assert.equal(find('get-decision-trail').actionVerb, 'GET');
  assert.equal(find('search-decisions').actionVerb, 'GET');
  assert.equal(find('record-decision').actionVerb, 'CREATE');
  for (const tool of MCP_TOOL_DEFINITIONS) {
    const { inputs } = find(tool.name);
    assert.deepEqual(Object.keys(inputs), Object.keys(tool.inputSchema.properties));
    assert.deepEqual(
      Object.keys(inputs).filter((name) => inputs[name].required),
      tool.inputSchema.required
    );
  }
  assert.deepEqual(Object.keys(find('get-decision-trail').inputs), ['issueKey']);
  assert.deepEqual(Object.keys(find('search-decisions').inputs), ['query']);
  assert.deepEqual(Object.keys(find('record-decision').inputs), ['issueKey', 'decision', 'rationale']);
  assert.equal(find('record-decision').inputs.rationale.required, false);
});

test('rovo:skill bundles a valid SKILL.md and references existing actions', () => {
  const skills = manifest.modules['rovo:skill'];
  assert.equal(skills.length, 1);
  const skill = skills[0];
  assert.equal(skill.key, 'explain-decision');
  const dir = skill.source.dir;
  assert.ok(exists(`${dir}/SKILL.md`), 'SKILL.md must exist');

  const actionKeys = manifest.modules.action.map((action) => action.key);
  for (const tool of skill.dependencies.tools) {
    assert.ok(actionKeys.includes(tool), `skill dependency ${tool} must be an action key`);
  }

  const raw = read(`${dir}/SKILL.md`);
  const match = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(match, 'SKILL.md must start with YAML frontmatter');
  const front = parseYaml(match[1]);
  const body = match[2];

  const dirName = path.basename(dir);
  assert.equal(front.name, dirName, 'skill name must match its directory');
  assert.match(front.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.ok(front.name.length <= 55);
  assert.ok(front.description.length >= 50 && front.description.length <= 1024);
  const allowedTools = String(front['allowed-tools'] ?? '').split(/\s+/).filter(Boolean);
  for (const tool of skill.dependencies.tools) {
    assert.ok(allowedTools.includes(tool), `allowed-tools must include ${tool}`);
  }
  assert.ok(body.trim().length > 100);
  assert.ok(body.split('\n').length <= 500);
  assert.ok(exists(`${dir}/references/evidence-and-scoring.md`));
  assert.ok(exists('mcp/SKILL.md'), 'external MCP skill file should be published in the repo');
});

test('rovo:agent references existing actions and skills and keeps name limits', () => {
  const agents = manifest.modules['rovo:agent'];
  assert.equal(agents.length, 1);
  const agent = agents[0];
  assert.equal(agent.key, 'decision-finder');
  assert.equal(agent.name, 'Decision Finder');
  assert.ok(agent.name.length <= 30);
  assert.ok(agent.description && agent.description.length > 20);
  assert.ok(typeof agent.prompt === 'string' && agent.prompt.length > 200);
  assert.match(agent.prompt, /get-decision-trail/);
  assert.match(agent.prompt, /Never invent/i);

  const actionKeys = manifest.modules.action.map((action) => action.key);
  const skillKeys = manifest.modules['rovo:skill'].map((skill) => skill.key);
  for (const action of agent.actions) assert.ok(actionKeys.includes(action));
  for (const skill of agent.skills) assert.ok(skillKeys.includes(skill));
  assert.ok(Array.isArray(agent.conversationStarters) && agent.conversationStarters.length >= 2);

  if (agent.icon) {
    const iconPath = agent.icon.replace(/^resource:[^;]+;/, '');
    assert.ok(exists(`static/panel/${iconPath}`));
  }
});

test('rovo:mcp exposes exactly the three actions as tools', () => {
  const mcps = manifest.modules['rovo:mcp'];
  assert.equal(mcps.length, 1, 'an app can have at most one rovo:mcp module');
  const mcp = mcps[0];
  assert.equal(mcp.key, 'dt-mcp');
  assert.ok(mcp.name.length <= 30);
  assert.ok(mcp.tools.length <= 50);

  const actionKeys = manifest.modules.action.map((action) => action.key);
  for (const tool of mcp.tools) assert.ok(actionKeys.includes(tool), `MCP tool ${tool} must be an action key`);
  assert.deepEqual(
    [...mcp.tools].sort(),
    MCP_TOOL_DEFINITIONS.map((tool) => tool.name).sort()
  );
});

test('zero-cost constraints: no Forge LLM, no Forge KVS, TWG used with REST fallback', () => {
  const deps = { ...packageJson.dependencies, ...packageJson.devDependencies };
  for (const banned of ['@forge/llm', '@forge/kvs']) {
    assert.equal(deps[banned], undefined, `${banned} must not be a dependency`);
    assert.equal((packageJson.dependencies ?? {})[banned], undefined);
  }

  const sourceFiles = walkFiles(path.join(ROOT, 'src'));
  for (const file of sourceFiles) {
    const content = readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /from\s+['"]@forge\/(llm|kvs)['"]/, `${path.relative(ROOT, file)} imports a banned package`);
    assert.doesNotMatch(content, /require\(\s*['"]@forge\/(llm|kvs)['"]\s*\)/, `${path.relative(ROOT, file)} requires a banned package`);
  }

  // No Forge storage scope / KVS usage in the manifest or code.
  const scopes = manifest.permissions.scopes;
  assert.ok(scopes.includes('read:jira-work'));
  assert.ok(scopes.includes('write:jira-work'));
  assert.ok(scopes.includes('search:confluence'));
  assert.ok(scopes.includes('read:graph:issue:jira'));
  assert.ok(scopes.includes('read:graph:page:confluence'));
  assert.ok(scopes.includes('read:graph:user:atlassian'));
  assert.ok(!scopes.includes('storage:app'), 'no Forge storage scope is needed');

  // Teamwork Graph is actually queried through the supported API, with fallback.
  const adaptersSource = read('src/forgeAdapters.js');
  assert.match(adaptersSource, /requestTeamworkGraph/);
  assert.match(adaptersSource, /confluencePageContributors/);
  assert.match(adaptersSource, /jiraWorkItemHierarchy/);
  assert.match(adaptersSource, /decisiontrail_PageContributors/);

  // Recorded decisions are stored in Jira (comment + issue entity property).
  const serviceSource = read('src/core/decisionService.js');
  assert.match(serviceSource, /properties\/decision-trail|setEntityProperty/);
  assert.match(serviceSource, /formatDecisionComment/);
});

test('README and Devpost submission drafts are present', () => {
  for (const file of ['README.md', 'DEVPOST_SUBMISSION.md', 'skills/explain-decision/SKILL.md', 'mcp/SKILL.md']) {
    assert.ok(exists(file), `missing ${file}`);
  }
});

test('package scripts run tests with node --test and build the panel', () => {
  assert.match(packageJson.scripts.test, /node --test/);
  assert.match(packageJson.scripts.build, /build-panel/);
  assert.equal(packageJson.type, 'module');
});

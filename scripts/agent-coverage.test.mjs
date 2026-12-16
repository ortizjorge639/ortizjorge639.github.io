import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { projectStories } from '../src/stories.ts';

// Check final exports, including post-initialization assignments.
test('Lineage trusted-localhost boundary survives catalog and final story export', async () => {
  const catalog = JSON.parse(await readFile(new URL('../src/project-catalog.json', import.meta.url), 'utf8'));
  const item = catalog.find(project => project.id === 'web-context-graph');
  assert.match(item.note, /broad local tool access/i);
  assert.match(item.note, /Do not expose the backend publicly/);
  const story = projectStories[item.id];
  const scene = story.scenes.find(scene => scene.id === 'trusted-localhost');
  assert.match(scene.body, /broad local tool access/i);
  assert.match(scene.body, /trusted localhost/i);
  assert.ok(scene.body.length <= 180);
  assert.deepEqual(story.scenes.map(scene => scene.beat), ['need','approach','flow','build','details','use']);
  assert.equal(story.scenes.reduce((sum, scene) => sum + scene.duration, 0), 50);
});

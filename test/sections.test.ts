import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAdmin, createFileState, createLocalStorage, type EditableComponent } from '../src/index.ts';
import { dropSlot, edgeScroll, moveSection, sectionOrder } from '../src/engine/section-order.ts';
import { componentValues } from '../src/engine/components.ts';

const ids = ['map', 'hours', 'trails'];
const labels = ['Map', 'Opening times', 'Hiking trails'];
const layout: EditableComponent = {
  id: 'visit', file: 'order.json', label: 'Visit page',
  fields: [{key: 'order', label: 'Order', type: 'order', options: ids.map((value,i) => ({value,label:labels[i]}))}],
};
const json = (order:string) => JSON.stringify({order});

test('only complete orders made of registered IDs pass', () => {
  assert.deepEqual(sectionOrder('hours,trails,map',ids), ['hours','trails','map']);
  for (const value of ['', 'map,trails', 'map,map,trails', 'trails,new,map', 'map,hours,trails,extra', 'Map,hours,trails', 'map, hours,trails']) {
    assert.equal(componentValues(layout, json(value)), null);
  }
  assert.equal(sectionOrder('map,map,hours',['map','map','hours']), null);
  assert.equal(sectionOrder('map,trails/x',['map','trails/x']), null);
  assert.equal(sectionOrder('map',['map']), null);
});

test('a short section can be dragged past taller ones in both directions', () => {
  const rows = [{id:'map', top:0, height:50},{id:'hours',top:50,height:300},{id:'trails',top:350,height:60}];
  assert.deepEqual(moveSection(ids, 'map', dropSlot(rows,'map',199)),ids);
  assert.deepEqual(moveSection(ids, 'map', dropSlot(rows,'map',201)),['hours','map','trails']);
  assert.deepEqual(moveSection(ids, 'map', dropSlot(rows,'map',395)),['hours','trails','map']);
  assert.deepEqual(moveSection(ids, 'trails', dropSlot(rows,'trails',20)),['trails','map','hours']);
  assert.deepEqual(moveSection(ids, 'trails', -1),ids);
  assert.deepEqual(moveSection(ids, 'unknown', 0),ids);
  assert.deepEqual(ids, ['map','hours','trails']);
});

test('a slow screen scrolls a long page as fast as a quick one', () => {
  const total = (ms: number) => Array.from({length: Math.round(960 / ms)}, () => edgeScroll(795, 0, 800, ms)).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(total(16) - total(96)) < 1);
  assert.ok(total(96) > 1000, 'about a second at the edge covers more than a screen');
  assert.equal(edgeScroll(400, 0, 800, 16), 0);
  assert.ok(edgeScroll(5, 0, 800, 16) < 0);
  assert.ok(edgeScroll(740, 0, 800, 16) < edgeScroll(795, 0, 800, 16), 'gentle near the start of the edge area');
  assert.equal(edgeScroll(795, 0, 800, 5000), edgeScroll(795, 0, 800, 120));
});

test('moving sections respects editor permissions and follows the normal conflict and undo flow', async t => {
  const dir = await mkdtemp(join(tmpdir(),'pm-order-'));
  t.after(() => rm(dir,{force:true,recursive:true}));
  const path = join(dir,layout.file);
  await writeFile(path,json(ids.join()));
  const storage = createLocalStorage({dir});
  const state = createFileState(join(dir,'.private'));
  const secret = randomUUID();
  const app = createAdmin({basePath:'/pagemancer',kind:'source',editor:{structure:false}},
    {secret,setupCode:randomUUID()},{storage,state,components:[layout]});
  const owner = await app.auth.createOwner('owner@example.invalid','Owner',randomUUID());
  const invite = await app.auth.invite('editor@example.invalid','Editor','editor');
  const editor = await app.auth.useLink(invite.token, randomUUID());
  assert.ok(editor);
  const original = await storage.read(layout.file);
  const post = async (operation:string, data:unknown, user = owner) => app.fetch(new Request('https://example.invalid/pagemancer/api/'+operation,{
    method:'POST', headers:{'x-site-admin':'1',authorization:'Bearer '+await app.auth.sessionFor(user)},body:JSON.stringify(data),
  }));
  const publish = (value: string, user = owner) => post('publish',{message:'Arrange sections', changes:[
    {path:layout.file, content:json(value),baseSha:original!.sha},
  ]},user);
  assert.equal((await publish('hours,map,trails', editor)).status,403);
  assert.equal((await publish('map,map,trails')).status,400);
  assert.equal(await readFile(path,'utf8'),json(ids.join()));
  const result = await publish('hours,map,trails');
  assert.equal(result.status,200);
  assert.equal((await publish('trails,map,hours')).status,409);
  assert.equal(await readFile(path,'utf8'),json('hours,map,trails'));
  const {commit} = await result.json();
  assert.equal((await post('revert',{id:commit})).status,200);
  assert.equal(await readFile(path,'utf8'),json(ids.join()));
});

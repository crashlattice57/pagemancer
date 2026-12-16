import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAdmin, createLocalStorage, createFileState, type EditableComponent } from '../src/index.ts';
import { bindComponents, componentValues } from '../src/engine/components.ts';
import { indexFile } from '../src/engine/live-index.ts';

const spec: EditableComponent = {
  id: 'hours', label: 'Visiting hours', file: 'hours.json',
  fields: [
    { key: 'start', label: 'Opening time', type: 'time' },
    { key: 'area', label: 'Entrance', type: 'select', options: [{value: 'A',label: 'North'}, {value: 'B',label: 'West'}] },
    { key: 'title', label: 'Heading', maxLength: 40 },
  ],
};
const original = { title: 'A', start: '09:00', area: 'A' };
const content = JSON.stringify(original, null, 2);

test('component bindings keep equal text independent and reject ambiguous keys', () => {
  const entries = indexFile({ path: spec.file, content });
  const controls = bindComponents([spec], entries).get(spec.id)!.controls;
  assert.deepEqual(controls.map(c => c.entry.attr), ['start','area','title']);
  assert.notEqual(controls[1].entry.start, controls[2].entry.start);
  assert.equal(bindComponents([spec], entries.slice(1)).size, 0);
  assert.equal(bindComponents([spec], [...entries, entries[0]]).size, 0);
  assert.equal(bindComponents([spec], entries.map(e => ({...e, file: 'other.json'}))).size, 0);
});

test('invalid fields, missing options, additional keys and malformed JSON are declined', () => {
  for (const change of [{start:'24:01'},{start:'8:00'},{start:'12:60'},{area:'C'},{title:' '},
    {title:'A'.repeat(41)},{title:42},{extra:true},{title:undefined}]) {
    assert.equal(componentValues(spec, JSON.stringify({...original, ...change})), null);
  }
  assert.equal(componentValues(spec, '{'), null);
  assert.deepEqual(componentValues(spec, content), original);
});

test('registered components use private source access, typed validation, shared history and undo', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pm-components-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  await writeFile(join(dir, spec.file), content);
  const storage = createLocalStorage({dir});
  const state = createFileState(join(dir, '.git-state'));
  const settings = {kind:'source',basePath:'/pagemancer'};
  const credentials = {secret:randomUUID(),setupCode:randomUUID()};
  const create = (components: EditableComponent[]) => createAdmin(settings,credentials,{storage,state,components});
  assert.throws(() => create([spec,spec]), /unique ID/);
  assert.throws(() => create([{...spec, file:'../hours.json'}]), /writable JSON/);
  const admin = create([spec]);
  const password = randomUUID();
  await admin.auth.createOwner('owner@example.invalid','Owner',password);
  let cookie = '';
  const call = (path:string, data?:unknown) => admin.fetch(new Request('https://example.invalid/pagemancer/api/'+path, {
    method:data ? 'POST':'GET', headers:{'x-site-admin':'1', cookie}, body:data ? JSON.stringify(data) : undefined,
  }));
  assert.equal((await call('source/index')).status,401);
  assert.equal(JSON.stringify(await (await call('boot')).json()).includes(spec.file),false);
  const login = await call('login',{email:'owner@example.invalid',password});
  cookie = login.headers.get('set-cookie')!.split(';')[0];
  const index = await (await call('source/index')).json();
  assert.deepEqual(index.components,[spec]);
  const entry = bindComponents([spec],index.entries).get('hours')!.controls[0].entry;
  const edited = await (await call('source/apply',{path:spec.file,edits:[{start:entry.start,end:entry.end,was:entry.text,newText:'10:30'}]})).json();
  const publish = (text:string) => call('publish',{message:'Change hours',changes:[{path:spec.file,content:text,baseSha:edited.sha}]});
  assert.equal((await publish(edited.content.replace('10:30','12:80'))).status,400);
  assert.equal(await readFile(join(dir,spec.file),'utf8'),content);
  const result = await (await publish(edited.content)).json();
  assert.ok(result.commit);
  assert.equal((await publish(edited.content)).status,409);
  assert.deepEqual(JSON.parse(await readFile(join(dir,spec.file),'utf8')),{...original,start:'10:30'});
  assert.equal((await call('revert',{id:result.commit})).status,200);
  assert.equal(await readFile(join(dir,spec.file),'utf8'),content);
});

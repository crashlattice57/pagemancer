// Rehearse production installation on disposable sites using the built package and local Git.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startServer } from '../dist/index.mjs';
import { verifyDeployment } from '../dist/setup.mjs';

for (let i=0;i<3;i++) {
 const temp=mkdtempSync(join(tmpdir(),'pm-clean-'));
 const dir=join(temp,'site');
 const git=(...args)=>execFileSync('git',args,{cwd:dir,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const setup=()=>execFileSync(process.execPath,[resolve('dist/cli.mjs'),'setup','.', '--host','server','--mode','standalone','--yes','--json'],{cwd:dir,encoding:'utf8',env:{...process.env,npm_config_offline:'true'},stdio:['ignore','pipe','pipe']});
 let server;
 async function boot(){
   const app=await startServer({dir,host:'127.0.0.1',port:0,serveSite:true,overrides:{state:{type:'file',dir:join(temp,'state')}}});
   server=app.server;
   return 'http://127.0.0.1:'+server.address().port;
 }
 async function stop(){
   server.closeAllConnections();
   await new Promise(done=>server.close(done));
   server=undefined;
 }
 try {
   cpSync('fixtures/static-html/site',dir,{recursive:true,filter:p=>!p.endsWith('/api')&&!p.endsWith('vercel.json')});
   git('init','-b','main');
   git('config','user.name','Website owner');git('config','user.email','team+pm-server@mooreiq.ai');
   const settings=join(dir,'site-admin.config.json');
   setup();
   const config=readFileSync(settings,'utf8');
   setup();
   assert.equal(readFileSync(settings,'utf8'),config);
   writeFileSync(settings,'{"basePth":"/wrong"}');
   assert.throws(setup);
   assert.equal(readFileSync(settings,'utf8'),'{"basePth":"/wrong"}');
   writeFileSync(settings,config);
   git('add','.');git('commit','-m','Site before handoff');
   const original=readFileSync(join(dir,'index.html'),'utf8');
   const changed=original.replace('Geysers, granite and sandstone','A new heading');
   const account={name:'Site owner',email:'team+pm-server@mooreiq.ai',password:randomUUID()};
   process.env.SITE_ADMIN_SETUP_CODE=randomUUID();
   let origin=await boot(), cookie='';
   const request=(path,body)=>fetch(origin+'/pagemancer/api/'+path,{headers:{origin,cookie,'content-type':'application/json','x-site-admin':'1'},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
   const sign=async (path,fields)=>{
     const res=await request(path,fields);
     assert.equal(res.status,200);
     cookie=res.headers.get('set-cookie').split(';')[0];
   };
   await assert.rejects(verifyDeployment(origin),/first owner/);
   await sign('setup',{...account,code:process.env.SITE_ADMIN_SETUP_CODE});
   await verifyDeployment(origin);
   const file=(await (await request('site')).json()).pages.find(p=>p.path==='index.html');
   const published=await request('publish',{message:'Change the heading',changes:[{path:'index.html',baseSha:file.sha,content:changed}]});
   assert.equal(published.status,200);
   assert.equal(await (await fetch(origin+'/')).text(),changed);
   const id=git('rev-parse','HEAD');
   await stop();
   cookie='';origin=await boot();
   await verifyDeployment(origin);
   await sign('login',account);
   assert.equal((await request('revert',{id})).status,200);
   assert.equal(await (await fetch(origin+'/')).text(),original);
   assert.equal(git('rev-list','--count','HEAD'),'3');
   console.log('PASS fresh install',i+1,'repeat setup, malformed settings refused, first owner, private access, publish visible, restart, login and byte-exact undo');
 } finally {
   if(server)await stop();
   rmSync(temp,{recursive:true,force:true});
 }
}

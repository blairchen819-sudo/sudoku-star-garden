import {createRequire} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEntryEdge,serveEntry,SYNTHETIC_FAMILY_CODE,SYNTHETIC_NEW_PUBLIC_ID} from './family-entry-fixture.mjs';
const require=createRequire(import.meta.url);const {webkit}=require('/tmp/node_modules/playwright');
const work=await mkdtemp(join(tmpdir(),'sudoku-offline-baseline-'));
let server,browser;
try {
const fixture=await createEntryEdge({live:true});server=await serveEntry(fixture,work,{http:true});server.stage('baseline',process.argv[2]);server.use('baseline');
browser=await webkit.launch({headless:true});const ctx=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'allow'});const p=await ctx.newPage();
await p.goto(server.siteOrigin+'/join/?e='+SYNTHETIC_NEW_PUBLIC_ID);await p.locator('#start:enabled').click();for(const d of SYNTHETIC_FAMILY_CODE)await p.locator('#keys .digit',{hasText:d}).click();await p.locator('#confirm').click();await p.waitForURL('**/play/');
await p.waitForFunction(()=>!document.getElementById('private-shell')?.hidden);await p.evaluate(()=>navigator.serviceWorker.ready);await p.reload();await p.waitForFunction(()=>!!navigator.serviceWorker.controller);
await ctx.setOffline(true);console.log('baseline offline',await p.evaluate(()=>!navigator.onLine));
try{await p.reload({waitUntil:'domcontentloaded',timeout:20000});console.log('offline reload success');}catch(e){console.log('offline reload error',e.message);process.exitCode=2;}
}finally{await browser?.close();await server?.close();await rm(work,{recursive:true,force:true});}

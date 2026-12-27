import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync, chmodSync } from 'node:fs'
import assert from 'node:assert/strict'
const pkg = JSON.parse(readFileSync('package.json'))
for (const name of ['sdk','core','http','dsh','cli','mcp']) {
 const dest='modules/'+name+'/dist/'
 mkdirSync(dest,{recursive:true})
 for (const file of readdirSync('packages/'+name+'/src')) {
  if(!file.endsWith('.ts'))continue
  for (const ext of ['.js','.d.ts']) {
   const target=file.slice(0,-3)+ext
   let data=readFileSync('build/'+name+'/src/'+target,'utf8')
     .replace(/(['"])@pcre\/(core|sdk|http)\1/g,'$1../../$2/dist/index.js$1')
     .replaceAll('2.0.0-dev.0',pkg.version)
   if(name==='http'&&target==='server.js')data='#!/usr/bin/env node\n'+data
   assert.ok(!data.includes('@pcre/'))
   writeFileSync(dest+target,data)
  }
 }
}
for (const f of ['core/dist/partitions.json','http/dist/console.js','http/dist/console.html'])copyFileSync('packages/'+f,'modules/'+f)
for (const f of Object.values(pkg.bin))chmodSync(f,0o755)

// Run from the repository root. Use the already released archive and npm
// tarball. Do not include the local environment, credentials or project data.
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {readFileSync as read,writeFileSync as write,copyFileSync as copy,mkdirSync as mkdir} from 'node:fs'
import {resolve,join,dirname} from 'node:path'

const [source,destination]=process.argv.slice(2)
assert.ok(source&&destination,'Expected release folder and new staging directory')
const stage=resolve(destination)
const pkg=JSON.parse(read('package.json'))
const lock=JSON.parse(read('package-lock.runtime.json'))
const name=pkg.name+'-'+pkg.version
assert.equal(name,'pcre-runtime-2.0.0-beta.6')
const client=name+'.tgz',image=name+'-linux-amd64.tar.gz'
const sha=(file)=>createHash('sha256').update(read(file)).digest('hex')
const expected=read('npm.sha256','utf8').trim().split(/\s+/)
assert.deepEqual(expected,[sha(join(source,client)),client])
const archive=sha(join(source,image)),compose=sha('compose.yaml')
assert.equal(archive,'4bc4b4920ea0886d5f1e119625361cd76e9750295cfc1e473729ef78bb944b5b')
assert.equal(compose,'f3a9aaf9c9afc41e6b83429e5aabc564898f9cd4e60a961278c01251c8453ec4')
mkdir(stage)
const files=[]
function emit(path,content){
 const target=join(stage,path)
 mkdir(dirname(target),{recursive:true})
 if(content===undefined)copy(path,target)
 else write(target,content,{flag:'wx'})
 files.push(path)
}
for(const file of [client,image])emit(file,read(join(source,file)))
for(const file of ['compose.yaml','scripts/seven-drill.mjs','tests/approved-examples.mjs',
  'examples/README.md','examples/approved-examples.mjs','examples/checked-count.mjs',
  'examples/checked-tool-text.mjs','examples/compacted-history.mjs','examples/cold-storage.mjs',
  'examples/count-prompt.mjs'])emit(file)
for(const file of ['README.md','compose.policy.yaml'])emit(file,read('installer/'+file))
const policy=sha(join(stage,'compose.policy.yaml'))
for(const file of ['install.cmd','install.sh']){
 const template=read('installer/'+file,'utf8').replaceAll('\r','')
 assert.ok(template.includes(compose)&&template.includes(archive)&&template.includes('@POLICY_SHA256@'))
 const script=template.replaceAll('@POLICY_SHA256@',policy)
 emit(file,file.endsWith('cmd')?script.replaceAll('\n','\r\n'):script)
}
const config={name:'pcre-runtime-host',version:pkg.version,private:true,type:'module',
 dependencies:{[pkg.name]:'file:'+client}}
assert.deepEqual(lock.packages[''].dependencies,pkg.dependencies)
for(const [id,p] of Object.entries(lock.packages)){
 if(!id)continue
 assert.ok(!p.dev&&!p.link&&p.integrity&&new URL(p.resolved).origin==='https://registry.npmjs.org')
}
lock.name=config.name
lock.version=pkg.version
lock.packages['']=config
lock.packages['node_modules/'+pkg.name]={version:pkg.version,resolved:'file:'+client,
 integrity:'sha512-'+createHash('sha512').update(read(join(stage,client))).digest('base64'),
 license:pkg.license,dependencies:pkg.dependencies,bin:pkg.bin,engines:pkg.engines}
for(const [file,value] of [['package.json',config],['package-lock.json',lock]])
 emit(file,JSON.stringify(value,null,2)+'\n')
emit('SHA256SUMS',files.sort().map(f=>sha(join(stage,f))+'  '+f+'\n').join(''))
console.log('Installer staged:',files.length,'files')

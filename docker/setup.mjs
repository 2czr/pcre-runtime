import {randomBytes} from 'node:crypto'
import {existsSync,readFileSync,writeFileSync,chownSync,chmodSync,renameSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
const file='/owner/password'
const config='/state/pcre.local'
if(process.argv[2]==='secret'){
 if(!existsSync(file)) {
   const temp=file+'.new'
   writeFileSync(temp,randomBytes(40).toString('hex'),{mode:0o400,flag:'wx'})
   chownSync(temp,70,70)
   renameSync(temp,file)
 }
 if(!/^[a-f0-9]{80}$/.test(readFileSync(file,'utf8')))throw Error('Invalid owner secret')
} else if(process.argv[2]==='init'){
 const password=readFileSync(file,'utf8')
 chownSync('/state',1000,1000)
 chmodSync('/state',0o700)
 process.setgroups([])
 process.setgid(1000)
 process.setuid(1000)
 const cli='/app/modules/cli/dist/index.js'
 const run=(cmd,extra={})=>execFileSync(process.execPath,[cli,cmd],{stdio:'inherit',env:{...process.env,...extra}})
 if(!existsSync(config)){
   if(existsSync(config+'.new'))throw Error('Interrupted initialization. Preserve the database and state volumes for recovery.')
   run('init',{PGPASSWORD:password,PCRE_CONFIG:config+'.new'})
   run('doctor',{PCRE_CONFIG:config+'.new'})
   renameSync(config+'.new',config)
 }else run('doctor')
}else throw Error('Expected secret or init')

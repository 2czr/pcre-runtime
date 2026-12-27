import {config} from '../modules/http/dist/runtime.js'
const cfg=await config()
const name=process.argv[2]
if(name==='control')console.log(cfg.control.key)
else {
 const user=cfg.users.find(u=>u.harness===name)
 if(!user)throw Error('Specify codex, dsh or control')
 console.log(JSON.stringify({PCRE_PROJECT:'local',PCRE_LIBRARY:user.library,PCRE_KEY:user.key}))
}

import {config,start} from '../modules/http/dist/runtime.js'
const cfg=await config()
const response=await fetch('http://127.0.0.1:'+cfg.port+'/health',{signal:AbortSignal.timeout(3000)})
if(!response.ok||!(await response.json()).ok)throw Error('Service unavailable')
await start(cfg,true)

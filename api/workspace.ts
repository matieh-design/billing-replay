import {api,json,readJSON} from '../server/http.ts';
import {parseRead,read,parseWrite,write,MAX_REQUEST} from '../server/storage.ts';

export default api(['GET','POST'],async (req,res)=>{
  if (req.method === 'GET') {
    const options = parseRead(new URL(req.url || '/','https://workspace.invalid').searchParams);
    return json(res,200,await read(options));
  }
  const update = parseWrite(await readJSON(req,MAX_REQUEST));
  json(res,200,await write(update));
});

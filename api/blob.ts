import {createHash} from 'node:crypto';
import {api,json,bodyBytes,media,HttpError} from '../server/http.ts';
import {database} from '../server/storage.ts';

export default api(['GET','PUT'],async (req,res)=>{
  const hash = new URL(req.url || '/','https://workspace.invalid').searchParams.get('hash');
  if (!/^[a-f0-9]{64}$/.test(hash || '')) throw new HttpError(400,'Invalid chunk hash.');
  if (req.method === 'PUT') {
    media(req,'application/octet-stream');
    const contents = await bodyBytes(req,512*1024);
    if (!contents.length || createHash('sha256').update(contents).digest('hex') !== hash) {
      throw new HttpError(400,'The chunk does not match its hash.');
    }
    await database().query(`INSERT INTO billing_replay_blobs (hash,contents) VALUES (decode($1,'hex'),$2)
      ON CONFLICT DO NOTHING`,[hash,contents]);
    return json(res,200,{hash});
  }
  const {rows} = await database().query("SELECT contents FROM billing_replay_blobs WHERE hash=decode($1,'hex')",[hash]);
  if (!rows.length) throw new HttpError(404,'The requested file chunk is unavailable.');
  res.statusCode = 200;
  res.setHeader('Content-Type','application/octet-stream');
  res.setHeader('Content-Disposition','attachment');
  res.end(rows[0].contents);
});

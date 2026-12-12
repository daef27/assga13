import { httpServerHandler } from 'cloudflare:node';
import app from './server.js';
import { registerWorkerViewEngine } from './worker-views.js';

registerWorkerViewEngine(app, `${process.cwd()}/views`);
app.listen(3000);

export default httpServerHandler({ port: 3000 });

import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import {
  loadCloudSnapshot,
  saveCloudImage,
  saveCloudSnapshot,
} from './cloudStore.js';

const originalUrl = process.env.SUPABASE_URL;
const originalKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const originalVercel = process.env.VERCEL;
const originalCloudflareWorkers = process.env.CLOUDFLARE_WORKERS;

afterEach(() => {
  mock.restoreAll();
  if (originalUrl === undefined) delete process.env.SUPABASE_URL;
  else process.env.SUPABASE_URL = originalUrl;
  if (originalKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = originalKey;
  if (originalVercel === undefined) delete process.env.VERCEL;
  else process.env.VERCEL = originalVercel;
  if (originalCloudflareWorkers === undefined) delete process.env.CLOUDFLARE_WORKERS;
  else process.env.CLOUDFLARE_WORKERS = originalCloudflareWorkers;
});

test('loads the persisted revision and state from Supabase', async () => {
  process.env.SUPABASE_URL = 'https://assga.example/';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  delete process.env.VERCEL;

  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    assert.equal(
      String(input),
      'https://assga.example/rest/v1/assga_app_state?id=eq.1&select=revision,data',
    );
    return Response.json([{ revision: 4, data: { associados: [] } }]);
  });

  assert.deepEqual(await loadCloudSnapshot(), {
    revision: 4,
    data: { associados: [] },
  });
});

test('writes through the revision-checked RPC and uploads member photos', async () => {
  process.env.SUPABASE_URL = 'https://assga.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  delete process.env.VERCEL;

  const requests: Array<{ url: string; init?: RequestInit }> = [];
  mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init });
    if (String(input).includes('/rpc/')) return Response.json({ revision: 5 });
    return Response.json({ Key: 'assga-uploads/photo.png' });
  });

  assert.equal(await saveCloudSnapshot(4, { eventos: [] }), 5);
  assert.equal(
    await saveCloudImage('member photo.png', 'image/png', new Uint8Array([1, 2, 3])),
    'https://assga.example/storage/v1/object/public/assga-uploads/member%20photo.png',
  );
  assert.deepEqual(JSON.parse(String(requests[0].init?.body)), {
    p_expected_revision: 4,
    p_next_data: { eventos: [] },
  });
  assert.equal(requests[1].init?.method, 'POST');
  assert.equal(requests[1].init?.headers && new Headers(requests[1].init.headers).get('x-upsert'), 'true');
});

test('refuses to fall back to local persistence in a Vercel deployment', async () => {
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.VERCEL = '1';

  await assert.rejects(loadCloudSnapshot(), /requires both SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY/);
});

test('refuses to fall back to local persistence in a Cloudflare Worker', async () => {
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.VERCEL;
  process.env.CLOUDFLARE_WORKERS = 'true';

  await assert.rejects(loadCloudSnapshot(), /requires both SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY/);
});

export interface CloudStoreSnapshot {
  revision: number;
  data: Record<string, unknown>;
}

function getCloudConfig(): { url: string; serviceRoleKey: string } | null {
  const url = process.env.SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (url && serviceRoleKey) {
    return { url: url.replace(/\/+$/, ''), serviceRoleKey };
  }

  if (url || serviceRoleKey || process.env.VERCEL || process.env.CLOUDFLARE_WORKERS === 'true') {
    throw new Error(
      'Cloud persistence requires both SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.',
    );
  }

  return null;
}

export function isCloudPersistenceEnabled(): boolean {
  return getCloudConfig() !== null;
}

function getHeaders(serviceRoleKey: string): HeadersInit {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    'Content-Type': 'application/json',
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function throwRequestError(response: Response, action: string): Promise<never> {
  const detail = await response.text();
  throw new Error(
    `Supabase ${action} failed (${response.status}): ${detail || response.statusText}`,
  );
}

export async function loadCloudSnapshot(): Promise<CloudStoreSnapshot | null> {
  const config = getCloudConfig();
  if (!config) return null;

  const response = await fetch(
    `${config.url}/rest/v1/assga_app_state?id=eq.1&select=revision,data`,
    { headers: getHeaders(config.serviceRoleKey) },
  );
  if (!response.ok) return throwRequestError(response, 'load');

  const rows: unknown = await response.json();
  if (!Array.isArray(rows) || rows.length !== 1) {
    throw new Error('Supabase state row is missing; apply the ASSGA cloud-store migration.');
  }

  const row = rows[0];
  if (
    !isRecord(row) ||
    typeof row.revision !== 'number' ||
    !Number.isInteger(row.revision) ||
    row.revision < 0 ||
    !isRecord(row.data)
  ) {
    throw new Error('Supabase returned an invalid ASSGA state row.');
  }

  return {
    revision: row.revision,
    data: row.data,
  };
}

export async function saveCloudSnapshot(
  expectedRevision: number,
  data: Record<string, unknown>,
): Promise<number> {
  const config = getCloudConfig();
  if (!config) throw new Error('Supabase cloud persistence is not configured.');

  const response = await fetch(`${config.url}/rest/v1/rpc/save_assga_app_state`, {
    method: 'POST',
    headers: getHeaders(config.serviceRoleKey),
    body: JSON.stringify({
      p_expected_revision: expectedRevision,
      p_next_data: data,
    }),
  });
  if (!response.ok) return throwRequestError(response, 'save');

  const result: unknown = await response.json();
  if (
    !isRecord(result) ||
    typeof result.revision !== 'number' ||
    !Number.isInteger(result.revision)
  ) {
    throw new Error('Supabase returned an invalid revision after saving ASSGA data.');
  }

  return result.revision;
}

export async function saveCloudImage(
  fileName: string,
  mimeType: string,
  content: Uint8Array,
): Promise<string | null> {
  const config = getCloudConfig();
  if (!config) return null;

  const body = new ArrayBuffer(content.byteLength);
  new Uint8Array(body).set(content);
  const response = await fetch(
    `${config.url}/storage/v1/object/assga-uploads/${encodeURIComponent(fileName)}`,
    {
      method: 'POST',
      headers: {
        ...getHeaders(config.serviceRoleKey),
        'Content-Type': mimeType,
        'x-upsert': 'true',
      },
      body,
    },
  );
  if (!response.ok) return throwRequestError(response, 'image upload');

  return `${config.url}/storage/v1/object/public/assga-uploads/${encodeURIComponent(fileName)}`;
}

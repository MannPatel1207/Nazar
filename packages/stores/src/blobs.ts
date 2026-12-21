import type { BlobStore } from './types.ts';

export class MemoryBlobs implements BlobStore {
  data = new Map<string, Uint8Array>();
  async put(key: string, d: Uint8Array) { this.data.set(key, d); }
  async get(key: string) { return this.data.get(key) ?? null; }
  async delete(key: string) { this.data.delete(key); }
}

// Cloudflare R2 through a Workers binding.
interface R2BucketLike {
  put(key: string, value: Uint8Array, opts?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(key: string): Promise<void>;
}
export class R2BindingBlobs implements BlobStore {
  private b: R2BucketLike;
  constructor(bucket: R2BucketLike) { this.b = bucket; }
  async put(key: string, d: Uint8Array, contentType?: string) { await this.b.put(key, d, { httpMetadata: { contentType } }); }
  async get(key: string) { const o = await this.b.get(key); return o ? new Uint8Array(await o.arrayBuffer()) : null; }
  async delete(key: string) { await this.b.delete(key); }
}

// Cloudflare R2 over its S3-compatible API (for Vercel functions), signed with AWS SigV4.
export interface R2S3Config { accountId: string; bucket: string; accessKeyId: string; secretAccessKey: string; fetch?: typeof fetch }
export class R2S3Blobs implements BlobStore {
  private cfg: R2S3Config;
  constructor(cfg: R2S3Config) { this.cfg = cfg; }
  private url(key: string) {
    if (!/^[A-Za-z0-9!_.*'()/-]{1,512}$/.test(key) || key.includes('..')) throw new Error('bad blob key');
    return `https://${this.cfg.accountId}.r2.cloudflarestorage.com/${this.cfg.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
  }
  private async send(method: string, key: string, body?: Uint8Array, contentType?: string): Promise<Response> {
    const url = new URL(this.url(key));
    const headers = await sigV4({ method, url, body: body ?? new Uint8Array(), contentType, region: 'auto', service: 's3', accessKeyId: this.cfg.accessKeyId, secretAccessKey: this.cfg.secretAccessKey });
    return (this.cfg.fetch ?? fetch)(url, { method, headers, body: body as BodyInit | undefined });
  }
  async put(key: string, d: Uint8Array, contentType = 'application/octet-stream') {
    const r = await this.send('PUT', key, d, contentType);
    if (!r.ok) throw new Error(`r2 put ${r.status}`);
  }
  async get(key: string) {
    const r = await this.send('GET', key);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`r2 get ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  }
  async delete(key: string) { const r = await this.send('DELETE', key); if (!r.ok && r.status !== 404) throw new Error(`r2 delete ${r.status}`); }
}

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
async function hmac(key: ArrayBuffer | Uint8Array<ArrayBuffer>, data: string) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(data));
}

export async function sigV4(o: { method: string; url: URL; body: Uint8Array; contentType?: string; region: string; service: string; accessKeyId: string; secretAccessKey: string; now?: Date }): Promise<Record<string, string>> {
  const now = o.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const payloadHash = hex(await crypto.subtle.digest("SHA-256", new Uint8Array(o.body)));
  const headers: Record<string, string> = { host: o.url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  if (o.contentType) headers['content-type'] = o.contentType;
  const names = Object.keys(headers).sort();
  const canonical = [
    o.method, o.url.pathname, o.url.searchParams.toString(),
    names.map((n) => `${n}:${headers[n]}\n`).join(''), names.join(';'), payloadHash
  ].join('\n');
  const scope = `${date}/${o.region}/${o.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, hex(await crypto.subtle.digest('SHA-256', enc.encode(canonical)))].join('\n');
  let k = await hmac(enc.encode('AWS4' + o.secretAccessKey), date);
  k = await hmac(k, o.region);
  k = await hmac(k, o.service);
  k = await hmac(k, 'aws4_request');
  const sig = hex(await hmac(k, toSign));
  const { host: _host, ...rest } = headers;
  return { ...rest, authorization: `AWS4-HMAC-SHA256 Credential=${o.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}` };
}

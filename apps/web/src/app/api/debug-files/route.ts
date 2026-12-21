// Debug-file upload for the CLI, CI and the OTA publish hook.
//   POST /api/debug-files?projectId=p_x&release=0193&name=index.android.bundle.map
//   Authorization: Bearer nz_tok_…   (scope debug-files:write)
//   Body: the raw file, or multipart/form-data with a "file" field (projectId/release/name may be form fields).
// Bearer-authenticated, so no cookie and no CSRF check. Max 20 MB.

import { debugFileKey } from '../../../../../../packages/symbolicate/src/index.ts';
import { errorResponse, json } from '@/lib/server/api.ts';
import { HttpError } from '@/lib/server/context.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { requireApiToken } from '@/lib/server/security.ts';

const MAX_DEBUG_FILE = 20 * 1024 * 1024;
const RELEASE = /^[A-Za-z0-9._-]{1,128}$/; // no '+' or '%': blob keys must stay plain (see README)
const NAME = /^[A-Za-z0-9._-]{1,200}$/;
const PROJECT = /^[A-Za-z0-9_-]{1,64}$/;

async function readLimited(req: Request, max: number): Promise<Uint8Array> {
  if (!req.body) throw new HttpError(400, 'empty_body');
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel(); throw new HttpError(413, 'too_large'); }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

export async function POST(req: Request): Promise<Response> {
  try {
    const tok = await requireApiToken(req, 'debug-files:write');
    const declared = Number(req.headers.get('content-length') ?? '0');
    if (declared > MAX_DEBUG_FILE + 64 * 1024) throw new HttpError(413, 'too_large');

    const sp = new URL(req.url).searchParams;
    let projectId = sp.get('projectId') ?? '';
    let release = sp.get('release') ?? '';
    let name = sp.get('name') ?? '';
    let data: Uint8Array;
    const ctype = (req.headers.get('content-type') ?? '').toLowerCase();
    if (ctype.startsWith('multipart/form-data')) {
      const raw = await readLimited(req, MAX_DEBUG_FILE + 64 * 1024);
      const form = await new Response(raw as BodyInit, { headers: { 'content-type': ctype } }).formData().catch(() => { throw new HttpError(400, 'bad_multipart'); });
      const file = form.get('file');
      if (!file || typeof file === 'string') throw new HttpError(400, 'missing_file');
      projectId ||= String(form.get('projectId') ?? '');
      release ||= String(form.get('release') ?? '');
      name ||= String(form.get('name') ?? file.name ?? '');
      data = new Uint8Array(await file.arrayBuffer());
      if (data.byteLength > MAX_DEBUG_FILE) throw new HttpError(413, 'too_large');
    } else {
      data = await readLimited(req, MAX_DEBUG_FILE);
    }
    if (!PROJECT.test(projectId)) throw new HttpError(400, 'invalid_project');
    if (!RELEASE.test(release)) throw new HttpError(400, 'invalid_release');
    if (!NAME.test(name) || name.startsWith('.')) throw new HttpError(400, 'invalid_name');
    if (data.byteLength === 0) throw new HttpError(400, 'empty_body');

    const { state, blobs } = await getDeps();
    if (!(await state.listProjects(tok.orgId)).some((p) => p.id === projectId)) throw new HttpError(404, 'project_not_found');
    const blobKey = debugFileKey(tok.orgId, projectId, release, name);
    await blobs.put(blobKey, data, 'application/octet-stream');
    const file = await state.addDebugFile(tok.orgId, { projectId, release, name, blobKey, sizeBytes: data.byteLength });
    await state.touchApiToken(tok.orgId, tok.tokenId);
    await state.audit(tok.orgId, tok.userId, 'debug_file.upload', `${projectId}/${release}/${name}`, { bytes: data.byteLength, token: tok.tokenId });
    return json({ id: file.id, projectId, release, name, sizeBytes: file.sizeBytes }, 201);
  } catch (e) {
    return errorResponse(e);
  }
}

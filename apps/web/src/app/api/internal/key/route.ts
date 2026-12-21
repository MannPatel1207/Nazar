// Ingest Worker KV-miss lookup: public key -> KeyRecord (or null). Bearer INTERNAL_SECRET.
import { z } from 'zod';
import { errorResponse, json, readJson } from '@/lib/server/api.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { requireInternalSecret } from '@/lib/server/security.ts';

const body = z.object({ publicKey: z.string().min(1).max(128) });

export async function POST(req: Request): Promise<Response> {
  try {
    requireInternalSecret(req);
    const { publicKey } = await readJson(req, body);
    const { state } = await getDeps();
    return json(await state.lookupKey(publicKey));
  } catch (e) {
    return errorResponse(e);
  }
}

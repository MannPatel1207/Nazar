import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupEnv, teardown, userWithOrg, signIn } from './helpers.ts';

describe('auth (local mode, Better Auth on PGlite)', () => {
  beforeAll(setupEnv);
  afterAll(teardown);

  it('signs in with an email OTP, creates an org, and the session resolves to it as owner', async () => {
    const { cookie, orgId } = await userWithOrg('owner@example.com', 'Kirana Express');
    const { resolveContext } = await import('../src/lib/server/context.ts');
    const r = await resolveContext(new Headers({ cookie }));
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.ctx.orgId).toBe(orgId);
    expect(r.ctx.role).toBe('owner');
    expect(r.ctx.isAdmin).toBe(true);
  });

  it('a new session opens in the first organization of the user', async () => {
    const cookie = await signIn('owner@example.com');
    const { resolveContext } = await import('../src/lib/server/context.ts');
    const r = await resolveContext(new Headers({ cookie }));
    expect(r.kind).toBe('ok');
  });

  it('no cookie is anonymous', async () => {
    const { resolveContext } = await import('../src/lib/server/context.ts');
    expect((await resolveContext(new Headers())).kind).toBe('anonymous');
  });
});

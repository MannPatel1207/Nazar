import { getAuth } from '@/lib/server/auth.ts';

// Better Auth's own endpoints (sign-in, OTP, OAuth callbacks, organizations). It applies its own
// origin checks to state-changing requests (trustedOrigins).
export async function GET(req: Request) { return (await getAuth()).handler(req); }
export async function POST(req: Request) { return (await getAuth()).handler(req); }

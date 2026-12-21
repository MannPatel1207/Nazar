'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client/api.ts';

export function EnableAi() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <div className="col g8">
      <button className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={async () => {
        setBusy(true); setErr('');
        try { await api('/api/settings', { method: 'PATCH', body: { aiEnabled: true } }); router.refresh(); }
        catch (e) { setErr((e as Error).message); setBusy(false); }
      }}>Turn on AI for this org</button>
      {err ? <div className="notice err" role="alert">{err}</div> : null}
    </div>
  );
}

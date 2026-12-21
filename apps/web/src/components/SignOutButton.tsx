'use client';
import { useRouter } from 'next/navigation';
import { authClient } from '@/lib/client/auth-client.ts';
import { ICON, Icon } from './icons.tsx';

export function SignOutButton() {
  const router = useRouter();
  return (
    <button type="button" className="btn xs" aria-label="Sign out" title="Sign out"
      onClick={async () => { await authClient.signOut(); router.push('/sign-in'); router.refresh(); }}>
      <Icon d={ICON.out} size={14} />
    </button>
  );
}

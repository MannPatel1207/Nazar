'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon } from './icons.tsx';

export interface NavItem { href: string; label: string; icon: string; badge?: string; soon?: boolean; exact?: boolean }

export function NavLinks({ items }: { items: NavItem[] }) {
  const path = usePathname();
  return (
    <>
      {items.map((it) => {
        if (it.soon) {
          return (
            <span key={it.label} className="nav-item soon" aria-disabled="true" title="Coming in a later phase">
              <Icon d={it.icon} /><span className="grow">{it.label}</span><span className="nav-badge">soon</span>
            </span>
          );
        }
        const active = it.exact ? path === it.href : path === it.href || path.startsWith(it.href + '/');
        return (
          <Link key={it.href} href={it.href} className={`nav-item${active ? ' active' : ''}`} aria-current={active ? 'page' : undefined}>
            <Icon d={it.icon} /><span className="grow">{it.label}</span>{it.badge ? <span className="nav-badge">{it.badge}</span> : null}
          </Link>
        );
      })}
    </>
  );
}

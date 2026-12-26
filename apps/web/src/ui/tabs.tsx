"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
export function Tabs({ label, items }: { label: string; items: [string, string][] }) {
  const path = usePathname();
  const active = [...items].sort((a, b) => b[0].length - a[0].length).find(([href]) => path === href || path.startsWith(`${href}/`))?.[0];
  return (
    <nav className="tabs" aria-label={label}>
      {items.map(([href, name]) => (
        <Link key={href} href={href} aria-current={href === active ? "page" : undefined}>
          {name}
        </Link>
      ))}
    </nav>
  );
}

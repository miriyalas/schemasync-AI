"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArchitectureIcon, ClockIcon, CodeIcon, FactCheckIcon, ShieldCheckIcon, SwapIcon } from "@yuktishaalaa/yuktai/icons";
import { cx } from "./ui";

// yuktai icons (@yuktishaalaa/yuktai/icons): one consistent, accessible icon set across the app
const NAV = [
  { href: "/", label: "New comparison", Icon: SwapIcon },
  { href: "/results", label: "Results", Icon: FactCheckIcon },
  { href: "/converter", label: "SQL Converter", Icon: CodeIcon },
  { href: "/audit", label: "Audit History", Icon: ClockIcon, badge: "AI" },
];

const ABOUT = [
  { href: "/quality", label: "Quality & tests", Icon: ShieldCheckIcon },
  { href: "/tech-stack", label: "Tech stack", Icon: ArchitectureIcon },
];

export function Sidebar() {
  const path = usePathname();
  return (
    <nav aria-label="Main" className="flex-[1_1_232px] max-w-full bg-gray-900 text-gray-200 px-4 py-6 flex flex-col gap-1">
      <Link href="/" className="flex items-center gap-2.5 px-2 pb-6 no-underline">
        <span className="w-8 h-8 rounded-lg bg-brand flex items-center justify-center">
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 8h14l-3-3M20 16H6l3 3" />
          </svg>
        </span>
        <span className="font-bold text-base text-white">SchemaSync AI</span>
      </Link>
      <div className="text-[11px] tracking-widest uppercase text-gray-400 px-3 py-2">Workspace</div>
      {NAV.map((n) => (
        <NavLink key={n.href} {...n} active={n.href === "/" ? path === "/" : path.startsWith(n.href)} />
      ))}
      <div className="text-[11px] tracking-widest uppercase text-gray-400 px-3 pt-5 pb-2">About</div>
      {ABOUT.map((n) => (
        <NavLink key={n.href} {...n} active={path.startsWith(n.href)} />
      ))}
      <div className="mt-auto px-3 pt-8 text-xs leading-relaxed text-gray-400">
        Reads metadata and audit records only. Passwords are never stored on the server.
      </div>
    </nav>
  );
}

function NavLink({ href, label, Icon, badge, active }: { href: string; label: string; Icon: typeof ClockIcon; badge?: string; active: boolean }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cx(
        "flex items-center gap-2.5 min-h-11 px-3 rounded-lg text-sm no-underline",
        active ? "bg-gray-800 text-white font-medium" : "text-gray-300 hover:bg-gray-800/60 hover:text-white"
      )}
    >
      <Icon size={18} strokeWidth={2} aria-hidden />
      {label}
      {badge && <span className="ml-auto rounded-md bg-brand px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-white">{badge}</span>}
    </Link>
  );
}

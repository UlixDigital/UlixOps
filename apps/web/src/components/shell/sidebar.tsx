"use client";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { BrandLogo } from "@/components/brand-logo";
import type { NavItem } from "@/lib/nav";
import { SIDEBAR_COOKIE } from "@/lib/ui-prefs";
import { cn } from "@/lib/utils";
import { NAV_ICONS } from "./icons";
import { useUnread } from "./unread";

function isActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function NavList({
  main,
  later,
  collapsed = false,
  onNavigate,
  unread = 0,
}: {
  main: NavItem[];
  later: NavItem[];
  collapsed?: boolean;
  onNavigate?: () => void;
  /** Unread notifications, shown on the Notifications row; hidden at 0. */
  unread?: number;
}) {
  const pathname = usePathname();
  const row = (item: NavItem) => {
    const Icon = NAV_ICONS[item.icon];
    const count = item.href === "/notifications" ? unread : 0;
    const countText = count > 99 ? "99+" : String(count);
    const body = (
      <>
        <span className="relative shrink-0">
          <Icon aria-hidden className={cn(collapsed ? "size-5" : "size-[18px]")} />
          {collapsed && count > 0 && (
            <span
              aria-hidden
              className="absolute -top-2 -right-2.5 min-w-4 rounded-full bg-destructive px-1 text-center text-[10px] leading-4 font-semibold text-white ring-2 ring-sidebar-brand"
            >
              {countText}
            </span>
          )}
        </span>
        {!collapsed && <span className="truncate">{item.label}</span>}
        {!collapsed && count > 0 && (
          <span className="ml-auto min-w-5 rounded-full bg-destructive px-1.5 text-center text-[11px] leading-5 font-semibold text-white tabular-nums">
            {countText}
          </span>
        )}
        {count > 0 && <span className="sr-only">{`${count} unread`}</span>}
        {!collapsed && item.soon && (
          <span className="ml-auto rounded bg-sidebar-accent px-1.5 py-0.5 text-[10px] font-medium text-sidebar-accent-foreground/80">
            Soon
          </span>
        )}
      </>
    );
    const base = cn(
      "flex h-10 w-full items-center gap-3 rounded-xl px-3 text-sm",
      collapsed && "justify-center px-0",
    );
    if (item.soon) {
      return (
        <li key={item.href}>
          <span
            aria-disabled="true"
            title={`${item.label}: coming soon (${item.soon})`}
            className={cn(base, "cursor-default text-sidebar-foreground/45")}
          >
            {body}
          </span>
        </li>
      );
    }
    const active = isActive(pathname, item.href);
    return (
      <li key={item.href}>
        <Link
          href={item.href}
          onClick={onNavigate}
          title={collapsed ? item.label : undefined}
          aria-current={active ? "page" : undefined}
          className={cn(
            base,
            "transition-colors duration-150",
            active
              ? "bg-sidebar-primary font-medium text-sidebar-primary-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.25)]"
              : "text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
          )}
        >
          {body}
        </Link>
      </li>
    );
  };
  return (
    <nav aria-label="Main" className={cn("grid", collapsed ? "gap-1" : "gap-6")}>
      <ul className={cn("grid", collapsed ? "gap-1" : "gap-0.5")}>{main.map(row)}</ul>
      {later.length > 0 ? (
        <div className="grid gap-1">
          {!collapsed && (
            <p className="px-2.5 text-[11px] font-medium tracking-wide text-sidebar-foreground/50 uppercase">
              Later phases
            </p>
          )}
          <ul className={cn("grid", collapsed ? "gap-1" : "gap-0.5")}>{later.map(row)}</ul>
        </div>
      ) : null}
    </nav>
  );
}

export function Sidebar({
  main,
  later,
  initiallyCollapsed,
  initialUnread = 0,
}: {
  main: NavItem[];
  later: NavItem[];
  initiallyCollapsed: boolean;
  initialUnread?: number;
}) {
  const unread = useUnread(initialUnread);
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    document.cookie = `${SIDEBAR_COOKIE}=${next ? "collapsed" : "open"}; path=/; max-age=31536000; samesite=strict; secure`;
  };
  const Toggle = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <aside
      className={cn(
        "glass sticky top-3 hidden h-[calc(100dvh-1.5rem)] shrink-0 flex-col text-sidebar-foreground transition-[width] duration-150 md:flex",
        collapsed ? "w-16" : "w-64",
      )}
    >
      <div
        className={cn("flex h-16 shrink-0 items-center px-3", collapsed && "justify-center px-0")}
      >
        <BrandLogo compact={collapsed} priority />
      </div>
      <div className="flex-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden px-2 py-2">
        <NavList main={main} later={later} collapsed={collapsed} unread={unread} />
      </div>
      <div className="border-t border-foreground/10 p-2">
        <button
          type="button"
          onClick={toggle}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className={cn(
            "flex h-10 w-full items-center gap-3 rounded-xl px-3 text-sm text-sidebar-foreground/70 transition-colors duration-150 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
            collapsed && "justify-center px-0",
          )}
        >
          <Toggle aria-hidden className={collapsed ? "size-5" : "size-[18px]"} />
          {!collapsed && "Collapse"}
        </button>
      </div>
    </aside>
  );
}

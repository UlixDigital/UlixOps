"use client";
import { LogOut, Menu, Search, UserRound, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/avatar";
import { BrandLogo } from "@/components/brand-logo";
import type { NavItem } from "@/lib/nav";
import { OPEN_PALETTE_EVENT } from "@/lib/ui-prefs";
import { cn } from "@/lib/utils";
import { NavList } from "./sidebar";
import { useUnread } from "./unread";

export function SearchButton() {
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(OPEN_PALETTE_EVENT))}
      className="glass-bar inline-flex h-10 w-full max-w-sm items-center gap-2 rounded-full border px-4 text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground"
    >
      <Search aria-hidden className="size-4" />
      <span className="flex-1 text-left">Search…</span>
      <kbd className="hidden rounded-md border bg-muted/60 px-1.5 font-mono text-[10px] sm:inline">
        ⌘K
      </kbd>
    </button>
  );
}

export function MobileNav({
  main,
  later,
  initialUnread = 0,
}: {
  main: NavItem[];
  later: NavItem[];
  initialUnread?: number;
}) {
  const unread = useUnread(initialUnread);
  const dialog = useRef<HTMLDialogElement>(null);
  const close = () => dialog.current?.close();
  return (
    <>
      <button
        type="button"
        onClick={() => dialog.current?.showModal()}
        aria-label="Open menu"
        className="inline-flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground md:hidden"
      >
        <Menu aria-hidden className="size-5" />
      </button>
      <dialog
        ref={dialog}
        aria-label="Menu"
        className="m-0 h-dvh max-h-none w-72 max-w-[85vw] bg-sidebar-brand p-0 text-sidebar-foreground backdrop:bg-black/40"
      >
        <div className="flex h-16 items-center justify-between px-4">
          <BrandLogo href={null} />
          <button
            type="button"
            onClick={close}
            aria-label="Close menu"
            className="rounded-md p-1.5 hover:bg-sidebar-accent"
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
        <div className="px-2 pb-4">
          <NavList main={main} later={later} onNavigate={close} unread={unread} />
        </div>
      </dialog>
    </>
  );
}

export function UserMenu({
  userId,
  avatarVersion,
  email,
  name,
  roleLabel,
  signOut,
}: {
  userId: string;
  avatarVersion: number;
  email: string;
  name: string | null;
  roleLabel: string;
  signOut: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Account menu"
        className="inline-flex rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <Avatar userId={userId} name={name} email={email} version={avatarVersion} />
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-64 rounded-lg border bg-popover p-1 text-popover-foreground shadow-sm">
          <div className="px-3 py-2">
            <p className="truncate text-sm font-medium">{name || email}</p>
            <p className="truncate text-xs text-muted-foreground">
              {name ? `${email} · ` : ""}
              {roleLabel}
            </p>
          </div>
          <div className="my-1 border-t" />
          <Link
            href="/account"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent"
          >
            <UserRound aria-hidden className="size-4" /> My account
          </Link>
          <form action={signOut}>
            <button
              type="submit"
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-accent",
              )}
            >
              <LogOut aria-hidden className="size-4" /> Sign out
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

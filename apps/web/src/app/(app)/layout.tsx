import { isClientViewer, NotificationList, Permission, canUser } from "@ulixops/shared";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { CompanyStatusBanner } from "@/components/company-status-banner";
import { BackToTop } from "@/components/shell/back-to-top";
import { CommandPalette } from "@/components/shell/command-palette";
import { NotificationBell } from "@/components/shell/notification-bell";
import { Sidebar } from "@/components/shell/sidebar";
import { MobileNav, SearchButton, UserMenu } from "@/components/shell/top-bar";
import { Toaster } from "@/components/toaster";
import { apiGet } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";
import { readFlash } from "@/lib/flash";
import { ROLE_LABELS } from "@/lib/format";
import { navFor, paletteLinksFor } from "@/lib/nav";
import { SIDEBAR_COOKIE } from "@/lib/ui-prefs";
import { logoutAction } from "../(auth)/actions";

// App shell (spec 3a): collapsible sidebar, top bar with Cmd+K search and the user menu.
export default async function AppLayout({ children }: Readonly<{ children: ReactNode }>) {
  const { user, org } = await requireSession();
  const jar = await cookies();
  const blocked = user.blockedPermissions.filter(
    (p): p is Permission => Permission.safeParse(p).success,
  );
  const { main, later } = navFor(user.role, org.isPlatform, blocked);
  // Unread alerts for the bell and its popups (A158); Client Viewer has no inbox (A178).
  const showBell = canUser(user, "notifications.view") && !isClientViewer(user.role);
  const bell = showBell
    ? await apiGet("/notifications?limit=8&unread=1", NotificationList, await apiAuth())
    : null;
  // One entry per address: a page in both lists (e.g. /reports) keeps its sidebar entry.
  const paletteLinks = [
    ...main
      .filter((item) => !item.soon)
      .map((item) => ({ href: item.href, label: item.label, group: "Go to" })),
    ...paletteLinksFor(user.role, org.isPlatform, blocked),
  ].filter((link, i, all) => all.findIndex((other) => other.href === link.href) === i);

  return (
    <div className="flex min-h-dvh gap-0 md:p-3 md:pr-0">
      <Sidebar
        main={main}
        later={later}
        initiallyCollapsed={jar.get(SIDEBAR_COOKIE)?.value === "collapsed"}
        initialUnread={bell?.ok ? bell.data.unreadCount : 0}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="relative z-40 flex h-16 items-center gap-4 px-4 md:px-8">
          <MobileNav
            main={main}
            later={later}
            initialUnread={bell?.ok ? bell.data.unreadCount : 0}
          />
          <div className="flex flex-1 md:justify-center md:pl-24">
            <SearchButton />
          </div>
          {bell && <NotificationBell initial={bell.ok ? bell.data : null} />}
          <UserMenu
            userId={user.id}
            avatarVersion={user.avatarVersion}
            email={user.email}
            name={user.name}
            roleLabel={ROLE_LABELS[user.role]}
            signOut={logoutAction}
          />
        </header>
        <main className="grid w-full min-w-0 flex-1 content-start gap-4 px-3 py-4 md:py-6">
          <CompanyStatusBanner org={org} canBill={canUser(user, "billing.manage")} />
          <div className="min-w-0">{children}</div>
        </main>
      </div>
      <BackToTop />
      <CommandPalette links={paletteLinks} signOut={logoutAction} />
      <Toaster message={await readFlash()} />
    </div>
  );
}

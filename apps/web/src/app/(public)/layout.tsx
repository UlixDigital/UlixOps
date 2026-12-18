import Link from "next/link";
import type { ReactNode } from "react";
import { BrandLogo } from "@/components/brand-logo";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// Public pages (A203): no app shell and no session needed.
export default function PublicLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-30 border-b bg-background">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-4 px-4 md:px-6">
          <BrandLogo href="/" priority className="shrink-0" imgClassName="h-8 sm:h-9" />
          <nav aria-label="Main" className="flex items-center gap-1 sm:gap-2">
            <a
              href="#features"
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "hidden sm:inline-flex",
              )}
            >
              Features
            </a>
            <a href="#pricing" className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Pricing
            </a>
            <Link href="/login" className={buttonVariants({ size: "sm" })}>
              Log in
            </Link>
          </nav>
        </div>
      </header>
      <main className="flex-1">{children}</main>
      <footer className="border-t">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-6 text-sm text-muted-foreground md:px-6">
          <span>© {new Date().getFullYear()} Ulix Digital. UlixOps is run by Ulix Digital.</span>
          <Link href="/login" className="hover:text-foreground hover:underline">
            Log in
          </Link>
        </div>
      </footer>
    </div>
  );
}

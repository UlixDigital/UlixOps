import { COMPANY_PLANS } from "@ulixops/shared";
import {
  Activity,
  BarChart3,
  Building2,
  ClipboardCheck,
  KeyRound,
  type LucideIcon,
  RefreshCw,
  ShieldCheck,
  ShieldHalf,
  Undo2,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { readSession } from "@/lib/auth";
import { cn } from "@/lib/utils";

export const metadata: Metadata = {
  title: "UlixOps · One secure hub for all your WordPress sites",
  description:
    "Updates, backups, monitoring and security for every WordPress site, in one place. By Ulix Digital.",
};

const FEATURES: { icon: LucideIcon; title: string; text: string }[] = [
  {
    icon: RefreshCw,
    title: "Safe updates",
    text: "Update plugins, themes and WordPress on one site or many. A snapshot is taken first, and a health check runs after.",
  },
  {
    icon: Undo2,
    title: "One-click rollback",
    text: "If an update breaks a site, roll it back from the snapshot. Visual checks compare pages before and after.",
  },
  {
    icon: Activity,
    title: "Monitoring",
    text: "Uptime, SSL certificates, domain expiry and PHP errors, with alerts by email and in the app.",
  },
  {
    icon: ShieldCheck,
    title: "Security scans",
    text: "Scheduled malware scans, file integrity checks against WordPress.org, and alerts for known plugin vulnerabilities.",
  },
  {
    icon: ClipboardCheck,
    title: "Approvals and audit log",
    text: "Risky and bulk actions need approval, and every change is recorded: who, what, which sites and when.",
  },
  {
    icon: BarChart3,
    title: "Monthly reports",
    text: "A clear PDF report per site or for all sites: updates, uptime, backups and security, ready to share.",
  },
];

const SECURITY: { icon: LucideIcon; text: string }[] = [
  { icon: KeyRound, text: "Two-factor sign-in for everyone" },
  { icon: ShieldHalf, text: "SSH keys kept in a vault, never shown" },
  { icon: Building2, text: "Each company's workspace is fully separate" },
];

const PLANS = (["SITE_1", "SITE_10", "SITE_25"] as const).map((key) => {
  const plan = COMPANY_PLANS[key];
  return { key, ...plan, perSite: plan.priceUsd / plan.sites };
});

const STEPS = [
  { title: "You're invited", text: "Ulix Digital sends your company a private registration link." },
  {
    title: "Register",
    text: "Confirm your company, choose a password and set up two-factor sign-in.",
  },
  { title: "Choose a plan", text: "Pick the number of websites you need, then add your sites." },
];

// Public home page (A203). People who are signed in go straight to their dashboard.
export default async function HomePage() {
  if ((await readSession()).status === "valid") redirect("/dashboard");

  return (
    <>
      <section className="border-b">
        <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 py-16 md:px-6 md:py-24">
          <p className="text-sm font-medium text-link">UlixOps by Ulix Digital</p>
          <h1 className="max-w-3xl text-3xl font-semibold tracking-tight text-balance sm:text-5xl">
            One secure hub for all your WordPress sites
          </h1>
          <p className="max-w-2xl text-base text-muted-foreground sm:text-lg">
            Update, back up, monitor and protect every website your company runs, from one place.
            Your company gets its own private workspace on our hosting.
          </p>
          <div className="flex flex-wrap gap-3">
            <Link href="/login" className={buttonVariants()}>
              Log in
            </Link>
            <a href="#pricing" className={buttonVariants({ variant: "outline" })}>
              See pricing
            </a>
          </div>
          <ul className="flex flex-wrap gap-x-6 gap-y-2 pt-2 text-sm text-muted-foreground">
            {SECURITY.map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-center gap-2">
                <Icon className="size-4 text-foreground" aria-hidden />
                {text}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section id="features" className="scroll-mt-16 border-b">
        <div className="mx-auto grid w-full max-w-6xl gap-8 px-4 py-16 md:px-6">
          <div className="grid gap-2">
            <h2 className="text-2xl font-semibold tracking-tight">Everything in one place</h2>
            <p className="max-w-2xl text-muted-foreground">
              The same tools Ulix Digital uses to look after its own client sites.
            </p>
          </div>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map(({ icon: Icon, title, text }) => (
              <li key={title} className="grid content-start gap-2 rounded-lg border bg-card p-5">
                <Icon className="size-5 text-link" aria-hidden />
                <h3 className="font-medium">{title}</h3>
                <p className="text-sm text-muted-foreground">{text}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section id="pricing" className="scroll-mt-16 border-b">
        <div className="mx-auto grid w-full max-w-6xl gap-8 px-4 py-16 md:px-6">
          <div className="grid gap-2">
            <h2 className="text-2xl font-semibold tracking-tight">Simple monthly pricing</h2>
            <p className="max-w-2xl text-muted-foreground">
              Every plan includes every feature. You pay for the number of websites. Prices in US
              dollars, billed monthly; cancel any time.
            </p>
          </div>
          <ul className="grid gap-4 md:grid-cols-3">
            {PLANS.map((plan) => {
              const featured = plan.key === "SITE_10";
              return (
                <li
                  key={plan.key}
                  className={cn(
                    "grid content-start gap-4 rounded-lg border bg-card p-6",
                    featured && "border-primary ring-1 ring-primary",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-medium">{plan.label}</h3>
                    {featured && (
                      <span className="rounded-md bg-primary/10 px-2 py-0.5 text-xs font-medium text-link">
                        Most popular
                      </span>
                    )}
                  </div>
                  <p>
                    <span className="text-4xl font-semibold tracking-tight">${plan.priceUsd}</span>
                    <span className="text-sm text-muted-foreground"> / month</span>
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {plan.sites === 1
                      ? "For one website."
                      : `Up to ${plan.sites} websites: $${plan.perSite} per website.`}
                  </p>
                </li>
              );
            })}
          </ul>
          <p className="text-sm text-muted-foreground">
            More than 25 websites? Talk to Ulix Digital for a custom price.
          </p>
        </div>
      </section>

      <section>
        <div className="mx-auto grid w-full max-w-6xl gap-8 px-4 py-16 md:px-6">
          <div className="grid gap-2">
            <h2 className="text-2xl font-semibold tracking-tight">How to join</h2>
            <p className="max-w-2xl text-muted-foreground">
              UlixOps is by invitation only. If you have a registration link from Ulix Digital, open
              it to get started.
            </p>
          </div>
          <ol className="grid gap-4 md:grid-cols-3">
            {STEPS.map((step, i) => (
              <li key={step.title} className="flex gap-3 rounded-lg border bg-card p-5">
                <span
                  aria-hidden
                  className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-link"
                >
                  {i + 1}
                </span>
                <span className="grid gap-1">
                  <span className="font-medium">{step.title}</span>
                  <span className="text-sm text-muted-foreground">{step.text}</span>
                </span>
              </li>
            ))}
          </ol>
          <div>
            <Link href="/login" className={buttonVariants({ variant: "outline" })}>
              Already registered? Log in
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}

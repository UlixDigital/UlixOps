import { CompanyList, canUser } from "@ulixops/shared";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { NoAccess } from "@/components/no-access";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";
import { NO_PASSWORD_MANAGER } from "@/lib/no-password-manager";
import { inviteCompanyAction } from "./actions";
import { CompaniesTable } from "./companies-table";

export const metadata: Metadata = { title: "Companies · UlixOps" };
export const dynamic = "force-dynamic";

// Ulix Digital's console for sister companies (A202). It shows only each company's name,
// owner, plan, status and site count: never its sites or data.
export default async function CompaniesPage() {
  const { user, org } = await requireSession();
  if (!org.isPlatform) notFound();
  if (!canUser(user, "platform.manage")) return <NoAccess role={user.role} what="companies" />;
  const res = await apiGet("/platform/companies", CompanyList, await apiAuth());

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Companies</h1>
        <p className="text-sm text-muted-foreground">
          Sister companies with their own workspace on this hub. Each one manages its own websites;
          you see only its plan, payment status and website count.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Invite a company</CardTitle>
          <CardDescription>
            UlixOps creates a one-time registration link (72 hours) for the company&apos;s owner.
            Send it to them privately: they confirm the company name, choose a password, set up 2FA
            and then choose a plan. UlixOps doesn&apos;t email the link itself.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm
            action={inviteCompanyAction}
            submitLabel="Create invite"
            linkLabel="Registration link"
            linkNote="Registration link: send it to the owner privately. It works once, for 72 hours."
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="company-name">Company name</Label>
                <Input
                  id="company-name"
                  name="companyName"
                  minLength={2}
                  maxLength={80}
                  required
                  {...NO_PASSWORD_MANAGER}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="company-email">Owner&apos;s email</Label>
                <Input
                  id="company-email"
                  name="email"
                  type="email"
                  maxLength={254}
                  required
                  {...NO_PASSWORD_MANAGER}
                />
              </div>
            </div>
          </ActionForm>
        </CardContent>
      </Card>

      {res.ok ? (
        <CompaniesTable companies={res.data.companies} />
      ) : (
        <Notice tone="error">Companies couldn&apos;t be loaded. Refresh the page.</Notice>
      )}
    </div>
  );
}

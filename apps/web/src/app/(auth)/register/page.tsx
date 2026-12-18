import { SetupInspectResponse, Token } from "@ulixops/shared";
import type { Metadata } from "next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { apiPost } from "@/lib/api";
import { RegisterCompanyForm } from "../forms";

export const metadata: Metadata = { title: "Register your company · UlixOps" };

// Company registration (A202): only by invite from Ulix Digital. The link is a one-time token
// for the company's Owner; after this step they set up 2FA, then choose a plan.
export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await searchParams;
  const valid = typeof token === "string" && Token.safeParse(token).success;
  const invite = valid
    ? await apiPost("/auth/setup/inspect", { setupToken: token }, SetupInspectResponse)
    : null;
  const company = invite?.ok ? invite.data.company : null;

  if (!valid || !invite?.ok || !company) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Registration link not valid</CardTitle>
        </CardHeader>
        <CardContent>
          <Notice tone="error">
            This link is invalid, has expired or was already used. Registration is by invitation
            only, and links work once, for 72 hours. Ask Ulix Digital for a new one.
          </Notice>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Register your company</CardTitle>
        <CardDescription>
          You&apos;re the owner for{" "}
          <span className="font-medium text-foreground">{invite.data.email}</span>. Next you&apos;ll
          set up two-factor authentication, then choose a plan.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <RegisterCompanyForm token={token} email={invite.data.email} companyName={company.name} />
      </CardContent>
    </Card>
  );
}

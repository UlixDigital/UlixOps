import type { SessionInfo } from "@ulixops/shared";
import Link from "next/link";
import { Notice } from "@/components/ui/notice";

const date = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

/**
 * What a company's people see while its account isn't fully active (A202, A204). Ulix never
 * sees it. The billing link is for the Owner; others are told to ask them.
 */
export function CompanyStatusBanner({
  org,
  canBill,
}: {
  org: SessionInfo["org"];
  canBill: boolean;
}) {
  if (org.isPlatform) return null;
  const fix = canBill ? (
    <Link href="/settings/billing" className="font-medium underline underline-offset-4">
      Go to Billing
    </Link>
  ) : (
    <span>Ask your company&apos;s Owner.</span>
  );
  switch (org.status) {
    case "INCOMPLETE":
      return (
        <Notice>
          {org.name} isn&apos;t on a plan yet, so websites can&apos;t be added. {fix}
        </Notice>
      );
    case "PAST_DUE":
      return org.readOnly ? (
        <Notice tone="error">
          The payment for {org.name} is overdue, so the workspace is read-only until it&apos;s paid.{" "}
          {fix}
        </Notice>
      ) : (
        <Notice>
          The last payment for {org.name} didn&apos;t go through. Everything still works
          {org.graceEndsAt ? ` until ${date(org.graceEndsAt)}` : ""}; update the payment details to
          keep it that way. {fix}
        </Notice>
      );
    case "SUSPENDED":
      return (
        <Notice tone="error">
          {org.name} is suspended: you can read your data, but nothing can be changed and no
          automatic checks run. Contact Ulix Digital.
        </Notice>
      );
    case "CANCELED":
      return (
        <Notice tone="error">
          The subscription for {org.name} has ended: you can read your data, but nothing can be
          changed. {canBill ? <>Choose a plan again in {fix}.</> : fix}
        </Notice>
      );
    default:
      return null;
  }
}

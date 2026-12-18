"use client";
import { COMPANY_PLANS, type CompanySummary } from "@ulixops/shared";
import type { ColumnDef } from "@tanstack/react-table";
import { ActionForm } from "@/components/action-form";
import { DataTable } from "@/components/data-table";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { NO_PASSWORD_MANAGER } from "@/lib/no-password-manager";
import {
  newInviteLinkAction,
  ownerRecoveryAction,
  resumeCompanyAction,
  setLimitAction,
  suspendCompanyAction,
} from "./actions";

const OK = "bg-success/10 text-success";
const WARN = "bg-warning/10 text-warning";
const BAD = "bg-destructive/10 text-destructive";
const MUTED = "bg-muted text-muted-foreground";

export function companyStatus(c: CompanySummary): { label: string; tone: string } {
  switch (c.status) {
    case "INCOMPLETE":
      return c.owner?.registered
        ? { label: "Awaiting payment", tone: WARN }
        : { label: "Invited", tone: MUTED };
    case "ACTIVE":
      return { label: "Active", tone: OK };
    case "PAST_DUE":
      return { label: "Payment overdue", tone: WARN };
    case "SUSPENDED":
      return { label: "Suspended", tone: BAD };
    case "CANCELED":
      return { label: "Cancelled", tone: MUTED };
  }
}

function planLabel(c: CompanySummary): string {
  if (!c.plan) return "No plan yet";
  if (c.plan === "CUSTOM") return "Custom";
  const plan = COMPANY_PLANS[c.plan];
  return `${plan.label} · $${plan.priceUsd}/mo`;
}

function Actions({ company }: { company: CompanySummary }) {
  const hidden = <input type="hidden" name="companyId" value={company.id} />;
  return (
    <div className="grid min-w-56 gap-3">
      {!company.owner?.registered && company.status === "INCOMPLETE" && (
        <ActionForm
          action={newInviteLinkAction}
          submitLabel="New invite link"
          variant="outline"
          linkLabel="Registration link"
          linkNote="Send this to the company's owner privately. It works once, for 72 hours; older links stop working."
        >
          {hidden}
        </ActionForm>
      )}
      {company.owner?.registered && (
        <ActionForm
          action={ownerRecoveryAction}
          submitLabel="Owner lost access"
          variant="outline"
          linkLabel="Owner setup link"
          linkNote="Send this to the Owner privately (their own email address). It works once, for 24 hours."
          confirm={{
            title: `Reset the Owner's sign-in for ${company.name}?`,
            description:
              "Their authenticator and passkeys stop working, they are signed out, and you get a one-time link to set a new password and 2FA. This is recorded in the audit log.",
          }}
        >
          {hidden}
        </ActionForm>
      )}
      <ActionForm action={setLimitAction} submitLabel="Set custom limit" variant="outline">
        {hidden}
        <div className="grid gap-1.5">
          <Label htmlFor={`limit-${company.id}`} className="text-xs">
            Websites allowed (deals above 25)
          </Label>
          <Input
            {...NO_PASSWORD_MANAGER}
            id={`limit-${company.id}`}
            name="siteLimit"
            type="number"
            min={1}
            max={10000}
            defaultValue={company.siteLimit ?? undefined}
            className="h-8 w-28"
            required
          />
        </div>
      </ActionForm>
      {company.status === "SUSPENDED" ? (
        <ActionForm action={resumeCompanyAction} submitLabel="Resume" variant="outline">
          {hidden}
        </ActionForm>
      ) : (
        <ActionForm
          action={suspendCompanyAction}
          submitLabel="Suspend"
          variant="destructive"
          confirm={{
            title: `Suspend ${company.name}?`,
            description:
              "Everyone in this company is signed out at once. They can sign in again and read their data, but can't change anything, and no automatic checks run for them. Nothing is deleted. You can resume it later.",
          }}
        >
          {hidden}
        </ActionForm>
      )}
    </div>
  );
}

const columns: ColumnDef<CompanySummary>[] = [
  {
    id: "company",
    header: "Company",
    accessorFn: (c) => `${c.name} ${c.owner?.email ?? ""}`,
    cell: ({ row }) => (
      <span className="grid">
        <span className="font-medium">{row.original.name}</span>
        <span className="text-xs text-muted-foreground">
          {row.original.owner
            ? `${row.original.owner.name ?? "Owner"} · ${row.original.owner.email}`
            : "No owner"}
        </span>
      </span>
    ),
  },
  {
    id: "status",
    header: "Status",
    accessorFn: (c) => companyStatus(c).label,
    cell: ({ row }) => {
      const status = companyStatus(row.original);
      return (
        <span className="grid gap-1">
          <span className={cn("w-fit rounded-md px-1.5 py-0.5 text-xs font-medium", status.tone)}>
            {status.label}
          </span>
          {row.original.inviteExpiresAt && (
            <span className="text-xs text-muted-foreground">
              Link open until {new Date(row.original.inviteExpiresAt).toLocaleString()}
            </span>
          )}
        </span>
      );
    },
  },
  { id: "plan", header: "Plan", accessorFn: planLabel },
  {
    id: "sites",
    header: "Websites",
    accessorFn: (c) => c.sitesUsed,
    cell: ({ row }) => `${row.original.sitesUsed} of ${row.original.siteLimit ?? "unlimited"}`,
  },
  {
    id: "created",
    header: "Invited",
    accessorFn: (c) => c.createdAt,
    cell: ({ row }) => timeAgo(row.original.createdAt),
  },
  {
    id: "actions",
    header: "Actions",
    enableSorting: false,
    cell: ({ row }) => <Actions company={row.original} />,
  },
];

export function CompaniesTable({ companies }: { companies: CompanySummary[] }) {
  return (
    <DataTable
      columns={columns}
      data={companies}
      searchLabel="Search companies"
      emptyText="No companies yet. Invite one above."
      initialSorting={[{ id: "created", desc: true }]}
    />
  );
}

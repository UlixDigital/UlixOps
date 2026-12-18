// Integration API keys (A133): request → second Admin approves → requester enters the key once
// within 24 hours. The page only ever shows whether a key is set and when, never the value.
import type { ApiKeyStatus } from "@ulixops/shared";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { CollapsibleCard } from "@/components/ui/collapsible-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { formatUtc } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  cancelApiKeyRequestAction,
  requestApiKeyAction,
  saveApiKeyAction,
  saveIntegrationAction,
} from "./api-key-actions";
import { INTEGRATION_FIELDS } from "./integration-fields";

export function ApiKeyCard({
  status,
  title,
  description,
}: {
  status: ApiKeyStatus | null;
  title: string;
  description: string;
}) {
  const request = status?.request ?? null;
  const fields = status ? INTEGRATION_FIELDS[status.name] : undefined;
  const canEnter = request?.status === "APPROVED" && request.ownRequest;

  return (
    <CollapsibleCard
      title={title}
      status={
        status
          ? status.setAt
            ? { active: true, label: "Configured" }
            : {
                active: false,
                label: status.vaultReachable ? "Not configured" : "Vault unreachable",
              }
          : { active: false, label: "Unknown" }
      }
      defaultOpen={request !== null}
      description={`${description} Setting or replacing it needs a second Admin's approval (a Super Admin approves their own); ${fields ? "everything you enter" : "the key"} is then stored only in the vault and is never shown again.`}
    >
      {!status ? (
        <Notice tone="error">The key status couldn&apos;t be loaded. Refresh the page.</Notice>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-mono text-xs font-medium">{status.name}</span>
          <span
            className={cn(
              "rounded-md px-1.5 py-0.5 text-xs font-medium",
              status.setAt ? "bg-success/10 text-success" : "bg-muted text-muted-foreground",
            )}
          >
            {status.setAt
              ? `Set ${formatUtc(status.setAt)}`
              : status.vaultReachable
                ? "Not set"
                : "Vault unreachable"}
          </span>
        </div>
      )}

      {status && !request && (
        <ActionForm
          action={requestApiKeyAction}
          submitLabel={
            fields
              ? status.setAt
                ? "Request to replace settings"
                : "Request to set up"
              : status.setAt
                ? "Request to replace key"
                : "Request to set key"
          }
          variant="outline"
        >
          <input type="hidden" name="name" value={status.name} />
        </ActionForm>
      )}

      {request?.status === "PENDING" && (
        <Notice>
          {request.ownRequest ? "Your request" : `${request.requestedBy ?? "An Admin"}'s request`}{" "}
          is waiting for{" "}
          {request.ownRequest ? "another Admin" : "an Admin other than the requester"} to approve it
          on the{" "}
          <Link href="/approvals" className="text-link hover:underline">
            Approvals
          </Link>{" "}
          page.
        </Notice>
      )}

      {status && request?.canCancel && request.status === "PENDING" && (
        <CancelRequest name={status.name} own={request.ownRequest} />
      )}

      {request?.status === "APPROVED" && !request.ownRequest && (
        <Notice>
          Approved. {request.requestedBy ?? "The requester"} can enter the key until{" "}
          {request.usableUntil ? formatUtc(request.usableUntil) : "the approval expires"}.
        </Notice>
      )}

      {status && request?.canCancel && request.status === "APPROVED" && !request.ownRequest && (
        <CancelRequest name={status.name} own={false} />
      )}

      {canEnter && status && fields && (
        <ActionForm action={saveIntegrationAction} submitLabel="Save in vault">
          <input type="hidden" name="name" value={status.name} />
          <input type="hidden" name="approvalId" value={request.id} />
          <div className="grid max-w-md gap-3">
            {fields.map((f) =>
              f.type === "checkbox" ? (
                <div key={f.name} className="grid gap-1">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name={f.name} />
                    {f.label}
                  </label>
                  {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
                </div>
              ) : (
                <div key={f.name} className="grid gap-1.5">
                  <Label htmlFor={`${status.name}-${f.name}`}>{f.label}</Label>
                  <Input
                    id={`${status.name}-${f.name}`}
                    name={f.name}
                    type={f.type ?? "text"}
                    required={f.required}
                    defaultValue={f.defaultValue}
                    placeholder={f.placeholder}
                    maxLength={500}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
                </div>
              ),
            )}
            <p className="text-xs text-muted-foreground">
              Approved. Enter all the details once, before{" "}
              {request.usableUntil ? formatUtc(request.usableUntil) : "the approval expires"}.
            </p>
          </div>
        </ActionForm>
      )}

      {canEnter && status && fields && <CancelRequest name={status.name} own />}

      {canEnter && status && !fields && (
        <ActionForm action={saveApiKeyAction} submitLabel="Save key in vault">
          <input type="hidden" name="name" value={status.name} />
          <input type="hidden" name="approvalId" value={request.id} />
          <div className="grid max-w-md gap-1.5">
            <Label htmlFor="api-key-value">API key</Label>
            <Input
              id="api-key-value"
              name="value"
              type="password"
              required
              minLength={16}
              maxLength={300}
              autoComplete="off"
              spellCheck={false}
            />
            <p className="text-xs text-muted-foreground">
              Approved. Paste the key once, before{" "}
              {request.usableUntil ? formatUtc(request.usableUntil) : "the approval expires"}.
            </p>
          </div>
        </ActionForm>
      )}

      {canEnter && status && !fields && <CancelRequest name={status.name} own />}
    </CollapsibleCard>
  );
}

/** Close an open request without saving anything, so the key can be requested again. */
function CancelRequest({ name, own }: { name: string; own: boolean }) {
  return (
    <ActionForm
      action={cancelApiKeyRequestAction}
      submitLabel="Cancel request"
      variant="outline"
      confirm={{
        title: "Cancel this request?",
        description: own
          ? "Nothing is saved and the vault stays as it is. To change it later you need a new request."
          : "Nothing is saved and the vault stays as it is. The requester will need to ask again.",
      }}
    >
      <input type="hidden" name="name" value={name} />
    </ActionForm>
  );
}

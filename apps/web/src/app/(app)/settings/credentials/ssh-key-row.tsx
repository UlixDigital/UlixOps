"use client";
// One vault SSH key: show public half again, or remove when unused (A189).
import type { CredentialView } from "@ulixops/shared";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { formatUtc } from "@/lib/format";
import { ENV_LABELS } from "@/lib/site-status";
import { cn } from "@/lib/utils";
import { deleteCredentialAction, revealCredentialPublicKeyAction } from "../actions";

export function SshKeyRow({ credential: c }: { credential: CredentialView }) {
  const inUse = c.usedBy.length > 0;
  return (
    <li className="grid gap-3 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <span className="font-mono text-xs font-medium">{c.name}</span>
          <span className="text-xs text-muted-foreground">
            Created {formatUtc(c.createdAt)} · {c.ageDays} days old
          </span>
          <span className="text-xs text-muted-foreground">
            {c.usedBy.length === 0
              ? "Not used by any site"
              : c.usedBy.map((u, i) => (
                  <span key={`${u.siteId}-${u.kind}`}>
                    {i > 0 && ", "}
                    <Link href={`/sites/${u.siteId}`} className="text-link hover:underline">
                      {u.siteName}
                    </Link>{" "}
                    ({ENV_LABELS[u.kind].toLowerCase()})
                  </span>
                ))}
          </span>
        </div>
        <span
          className={cn(
            "rounded-md px-1.5 py-0.5 text-xs font-medium",
            c.rotationDue ? "bg-warning/10 text-warning" : "bg-success/10 text-success",
          )}
        >
          {c.rotationDue ? "Rotation due" : "Current"}
        </span>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <ActionForm
          action={revealCredentialPublicKeyAction}
          submitLabel="Show public key"
          variant="outline"
          linkLabel="Public key"
          linkNote="Public key: add it to the server's authorized keys (or the host's SSH keys UI)."
          pendingLabel="Loading key…"
          className="min-w-[12rem] flex-1"
        >
          <input type="hidden" name="name" value={c.name} />
        </ActionForm>
        {inUse ? (
          <p className="max-w-xs self-center text-xs text-muted-foreground">
            Remove is blocked while a site still uses this key. Switch the site to another key
            first.
          </p>
        ) : (
          <ActionForm
            action={deleteCredentialAction}
            submitLabel="Remove"
            variant="destructive"
            pendingLabel="Removing…"
            confirm={{
              title: `Remove ${c.name}?`,
              description:
                "This deletes the private key from the vault. Servers that still have the public key installed will no longer accept it for UlixOps. This cannot be undone.",
            }}
          >
            <input type="hidden" name="name" value={c.name} />
          </ActionForm>
        )}
      </div>
    </li>
  );
}

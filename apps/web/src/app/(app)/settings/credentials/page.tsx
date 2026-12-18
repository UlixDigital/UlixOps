// Vault credentials (spec 5 and screen 22): SSH key names, age and rotation reminders. Private
// keys never reach this page; the public half can be shown again (derived in the runner, A189).
import { ApiKeyStatus, CredentialList, ROTATION_DAYS, canUser } from "@ulixops/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { NoAccess } from "@/components/no-access";
import { CollapsibleCard } from "@/components/ui/collapsible-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";
import { createCredentialAction } from "../actions";
import { ApiKeyCard } from "./api-key-card";
import { SshKeyRow } from "./ssh-key-row";

export const metadata: Metadata = { title: "Credentials · UlixOps" };

export default async function CredentialsPage() {
  const { user, org } = await requireSession();
  if (!canUser(user, "secrets.manage")) return <NoAccess role={user.role} what="credentials" />;
  const auth = await apiAuth();
  // Null when the runner or the vault can't be reached (including a timeout).
  const keyStatus = (name: string) =>
    apiGet(`/credentials/api-keys/${name}`, ApiKeyStatus, auth, { timeoutMs: 15_000 }).then(
      (res) => (res.ok ? res.data : null),
      () => null,
    );
  const [credentials, wordfence, cloudflare, stripe, jira, smtp, wpengine] = await Promise.all([
    apiGet("/credentials", CredentialList, auth, { timeoutMs: 15_000 }).then(
      (res) => (res.ok ? res.data.credentials : null),
      () => null,
    ),
    org.isPlatform ? keyStatus("wordfence_api_key") : null,
    org.isPlatform ? keyStatus("cloudflare_api_token") : null,
    org.isPlatform ? keyStatus("stripe_secret_key") : null,
    org.isPlatform ? keyStatus("jira_config") : null,
    org.isPlatform ? keyStatus("smtp_config") : null,
    org.isPlatform ? keyStatus("wpengine_api_config") : null,
  ]);
  const due = credentials?.filter((c) => c.rotationDue) ?? [];

  return (
    <div className="grid gap-6">
      {org.isPlatform && (
        <>
          <ApiKeyCard
            status={wordfence}
            title="Wordfence Intelligence API key"
            description="Lets UlixOps download the Wordfence vulnerability feed for the Security page. Nothing is installed on the sites. Get a free key at wordfence.com → Account → Integrations."
          />

          <ApiKeyCard
            status={cloudflare}
            title="Cloudflare API token"
            description="Lets UlixOps read and change DNS records and purge the cache on the Cloudflare page. Create it in Cloudflare (logged in as the Ulix Digital user that can see the client domains): My Profile → API Tokens → Create Token → Custom token. Permissions: Zone · Zone · Read, Zone · DNS · Edit, Zone · Cache Purge · Purge. Zone Resources: Include · All zones from an account (repeat the row for each client account), or Specific zones. No other permissions. Client domains in another Cloudflare account appear once that account invites the Ulix Digital user as a member."
          />

          <ApiKeyCard
            status={stripe}
            title="Stripe secret key"
            description="Lets sister companies choose and pay for their plan (Settings → Billing). Use a restricted key from Stripe → Developers → API keys with write access to Customers, Checkout Sessions, Subscriptions and Customer portal; a test-mode key (sk_test_ or rk_test_) while testing. The webhook signing secret and price ids go in the server's environment, not here."
          />

          <ApiKeyCard
            status={jira}
            title="Jira"
            description="Opens one Jira task for each alert that needs action (Settings → Notifications chooses which). Jira Cloud only. Create the API token at id.atlassian.com → Security → API tokens, and use the email of the Atlassian account that owns it."
          />

          <ApiKeyCard
            status={smtp}
            title="Email (SMTP)"
            description="The mail server UlixOps sends alert emails and monthly report PDFs through. Use your email provider's SMTP details. Connections without TLS are refused: use port 465 with TLS, or port 587 (STARTTLS)."
          />

          <ApiKeyCard
            status={wpengine}
            title="WP Engine API"
            description="The WP Engine API user and password, kept for features that talk to WP Engine. Create them in WP Engine's User Portal → API Access."
          />

          <p className="text-sm text-muted-foreground">
            Google Drive backups (client ID, secret, backup key and sign-in) are under{" "}
            <Link href="/settings/google-drive" className="text-link hover:underline">
              Settings → Google Drive
            </Link>
            .
          </p>
        </>
      )}

      <CollapsibleCard
        title="Create an SSH key"
        description="The runner makes an Ed25519 key pair and stores the private key in the vault. You get the public key to install on the server (WP Engine: User Portal → SSH keys). You can show the public key again from the list below. Nobody, including you, ever sees the private key."
      >
        <ActionForm
          action={createCredentialAction}
          submitLabel="Create key"
          linkLabel="Public key"
          linkNote="Public key: add it to the server's authorized keys, then use this key name when adding the site."
        >
          <div className="grid max-w-sm gap-1.5">
            <Label htmlFor="credential-name">Key name</Label>
            <Input
              id="credential-name"
              name="name"
              placeholder="ACME_SSH_KEY"
              required
              maxLength={64}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </ActionForm>
      </CollapsibleCard>

      <CollapsibleCard
        title="SSH keys in the vault"
        note={
          credentials
            ? `${credentials.length} key${credentials.length === 1 ? "" : "s"}`
            : undefined
        }
        defaultOpen={due.length > 0 || !credentials}
      >
        {!credentials && (
          <Notice tone="error">
            The runner couldn&apos;t list the vault. Check that the runner and the vault are
            running, then refresh.
          </Notice>
        )}
        {due.length > 0 && (
          <Notice>
            {due.length === 1 ? "1 key is" : `${due.length} keys are`} older than {ROTATION_DAYS}{" "}
            days. To rotate: create a new key, install it on the server, switch the site to it
            (another Admin approves), test, then Remove the old key here (and on the server).
          </Notice>
        )}
        {credentials?.length === 0 && (
          <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
            No SSH keys yet. Create one above.
          </p>
        )}
        {credentials && credentials.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {credentials.map((c) => (
              <SshKeyRow key={c.name} credential={c} />
            ))}
          </ul>
        )}
      </CollapsibleCard>
    </div>
  );
}

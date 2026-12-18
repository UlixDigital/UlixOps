// A company's own Google Drive for its quick snapshots (A226). Signing in is the only step: the
// backup key is made and kept for the company automatically, and nothing secret is shown.
import { type DriveView, DriveView as DriveViewSchema } from "@ulixops/shared";
import { ActionForm } from "@/components/action-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth } from "@/lib/auth";
import { formatBytes } from "@/lib/backups";
import { formatUtc } from "@/lib/format";
import { widthPct } from "@/lib/pct-class";
import { cn } from "@/lib/utils";
import { signInWithGoogleAction } from "./actions";

export async function CompanyDrivePanel() {
  const res = await apiGet("/company-drive", DriveViewSchema, await apiAuth(), {
    timeoutMs: 30_000,
  });
  const drive: DriveView | null = res.ok ? res.data : null;
  const quota =
    drive?.connected && drive.limit
      ? Math.min(100, Math.round(((drive.usage ?? 0) / drive.limit) * 100))
      : null;
  const signInReady = Boolean(drive?.setup.clientId && drive.setup.clientSecret);

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Your Google Drive</CardTitle>
          <CardDescription>
            Before a plugin, theme or WordPress update, UlixOps saves a restore point of what it is
            about to change. It goes to your own Google Drive, in a folder called “UlixOps Backups”,
            encrypted. UlixOps can only see the files it creates there. Without a connected Drive,
            updates are blocked, because there would be nothing to go back to.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {!drive ? (
            <Notice tone="error">
              The connection status couldn&apos;t be loaded. Refresh the page.
            </Notice>
          ) : drive.connected ? (
            <div className="grid gap-3">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <span className="rounded-md bg-success/10 px-1.5 py-0.5 text-xs font-medium text-success">
                  Connected
                </span>
                {drive.email ?? "Google Drive"}
                {drive.connectedAt && (
                  <span className="text-muted-foreground">
                    since {formatUtc(drive.connectedAt)}
                  </span>
                )}
              </p>
              {quota !== null && (
                <div className="grid max-w-md gap-1.5">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>Storage used</span>
                    <span>
                      {formatBytes(drive.usage)} of {formatBytes(drive.limit)}
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn(
                        "h-full rounded-full",
                        quota > 90 ? "bg-destructive" : "bg-primary",
                        widthPct(quota),
                      )}
                    />
                  </div>
                </div>
              )}
            </div>
          ) : (
            drive.error && <Notice>{drive.error}</Notice>
          )}
          {drive && signInReady && (
            <ActionForm
              action={signInWithGoogleAction}
              submitLabel={drive.connected ? "Sign in with Google again" : "Sign in with Google"}
              variant={drive.connected ? "outline" : "default"}
              pendingLabel="Opening Google…"
            />
          )}
          {drive && !signInReady && (
            <Notice>
              Google sign-in isn&apos;t switched on for companies yet. Contact Ulix Digital.
            </Notice>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

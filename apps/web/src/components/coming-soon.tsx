import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * For a company workspace (A199): areas that use Ulix Digital's own accounts (Cloudflare DNS,
 * Google Drive backups, the IP allowlist) are not available to companies yet.
 */
export function ComingSoon({ what }: { what: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Coming soon</CardTitle>
        <CardDescription>
          {what} isn&apos;t available for your company yet. It will arrive in a later update.
        </CardDescription>
      </CardHeader>
    </Card>
  );
}

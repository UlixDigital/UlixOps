"use client";

import type { VisualSiteConfigView } from "@ulixops/shared";
import { useState, useTransition } from "react";
import { saveVisualSiteConfigAction } from "@/app/(app)/monitoring/visual/actions";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

const lines = (text: string): string[] =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** Which pages this site's visual check looks at (sitemap + links, caps and path rules). */
export function VisualPagesForm({
  siteId,
  kind,
  config,
  canEdit,
}: {
  siteId: string;
  kind: "PRODUCTION" | "STAGING";
  config: VisualSiteConfigView;
  canEdit: boolean;
}) {
  const [discover, setDiscover] = useState<"default" | "on" | "off">(
    config.discover === null ? "default" : config.discover ? "on" : "off",
  );
  const [maxPages, setMaxPages] = useState(config.maxPages === null ? "" : String(config.maxPages));
  const [include, setInclude] = useState(config.include.join("\n"));
  const [exclude, setExclude] = useState(config.exclude.join("\n"));
  const [ignore, setIgnore] = useState(config.ignore.join("\n"));
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const field = "rounded-md border bg-background px-2 py-1.5 text-sm";

  return (
    <Card className="grid gap-3 p-4">
      <div>
        <h3 className="text-sm font-medium">Pages to check</h3>
        <p className="text-xs text-muted-foreground">
          Right now:{" "}
          {config.effective.enabled
            ? "finds pages automatically (sitemap.xml, then links on the homepage)"
            : "only the homepage and Settings → Health checks paths"}
          , up to {config.effective.maxPages} pages. Login, admin, feeds and the REST API are never
          checked.
        </p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="grid gap-1 text-sm">
          <span className="text-muted-foreground">Find pages automatically</span>
          <select
            className={field}
            value={discover}
            disabled={!canEdit}
            onChange={(e) => setDiscover(e.target.value as typeof discover)}
          >
            <option value="default">Company default</option>
            <option value="on">Yes</option>
            <option value="off">No, only the listed pages</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          <span className="text-muted-foreground">Most pages per check (1–50)</span>
          <input
            type="number"
            min={1}
            max={50}
            placeholder="Company default"
            className={field}
            value={maxPages}
            disabled={!canEdit}
            onChange={(e) => setMaxPages(e.target.value)}
          />
        </label>
        <label className="grid gap-1 text-sm">
          <span className="text-muted-foreground">Only these paths, one per line (optional)</span>
          <textarea
            rows={4}
            className={`${field} font-mono`}
            placeholder={"/blog/*\n/services/pricing"}
            value={include}
            disabled={!canEdit}
            onChange={(e) => setInclude(e.target.value)}
          />
          <span className="text-xs text-muted-foreground">
            * matches anything. A path without * is always checked, even if no link leads to it.
          </span>
        </label>
        <label className="grid gap-1 text-sm">
          <span className="text-muted-foreground">Never check these paths, one per line</span>
          <textarea
            rows={4}
            className={`${field} font-mono`}
            placeholder={"/cart/*\n/my-account*"}
            value={exclude}
            disabled={!canEdit}
            onChange={(e) => setExclude(e.target.value)}
          />
        </label>
        <label className="grid gap-1 text-sm md:col-span-2">
          <span className="text-muted-foreground">
            Ignore these parts of every page, CSS selectors one per line (optional)
          </span>
          <textarea
            rows={3}
            className={`${field} font-mono`}
            placeholder={".promo-slider\n#live-visitor-counter"}
            value={ignore}
            disabled={!canEdit}
            onChange={(e) => setIgnore(e.target.value)}
          />
          <span className="text-xs text-muted-foreground">
            Content that changes by itself (ads, sliders, counters, dates, latest-post lists,
            videos, cookie banners and chat widgets) is already ignored. Add anything else here; it
            is hidden in the screenshots and left out of the comparison.
          </span>
        </label>
      </div>
      {canEdit ? (
        <div className="flex items-center gap-3">
          <Button
            type="button"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const n = maxPages.trim() === "" ? null : Number(maxPages);
                const res = await saveVisualSiteConfigAction(siteId, kind, {
                  discover: discover === "default" ? null : discover === "on",
                  maxPages: n !== null && Number.isFinite(n) ? Math.round(n) : null,
                  include: lines(include),
                  exclude: lines(exclude),
                  ignore: lines(ignore),
                });
                setMessage(res.ok ? "Saved. The next check uses these rules." : res.error);
              })
            }
          >
            Save page rules
          </Button>
          {message ? <span className="text-xs text-muted-foreground">{message}</span> : null}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Only Admins can change these rules.</p>
      )}
    </Card>
  );
}

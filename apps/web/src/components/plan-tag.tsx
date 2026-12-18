// Cloudflare plan as a tag: "Free plan" in grey, a paid plan (Pro, Business…) in the accent colour.
import { planLabel } from "@ulixops/shared";
import { cn } from "@/lib/utils";

export function PlanTag({ plan }: { plan: string | null }) {
  const { label, paid } = planLabel(plan);
  return (
    <span
      title={plan ? `Cloudflare plan: ${plan}` : "Cloudflare plan not known"}
      className={cn(
        "rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap",
        paid ? "bg-primary/10 text-link" : "bg-muted text-muted-foreground",
      )}
    >
      {label}
    </span>
  );
}

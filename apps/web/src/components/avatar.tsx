import { cn } from "@/lib/utils";

const SIZES = {
  sm: "size-7 text-[10px]",
  md: "size-9 text-xs",
  lg: "size-20 text-xl",
} as const;

export function initialsOf(name: string | null | undefined, email: string): string {
  return (
    (name || email)
      .replace(/[^A-Za-z ]/g, " ")
      .trim()
      .split(/\s+/)
      .map((p) => p[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "U"
  );
}

/**
 * A person's picture, or their initials when they have none. `version` (0 = none) is part of
 * the address so a new picture shows up at once while old ones stay cached.
 */
export function Avatar({
  userId,
  name,
  email,
  version,
  size = "md",
  className,
}: {
  userId: string;
  name: string | null;
  email: string;
  version: number;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const base = cn(
    "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold select-none",
    SIZES[size],
    className,
  );
  if (version > 0) {
    return (
      // A tiny same-site image behind a login; next/image's optimizer adds nothing here.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={`/api/avatar/${userId}?v=${version}`}
        alt=""
        width={80}
        height={80}
        className={cn(base, "bg-muted object-cover")}
      />
    );
  }
  return (
    <span aria-hidden className={cn(base, "bg-primary text-primary-foreground")}>
      {initialsOf(name, email)}
    </span>
  );
}

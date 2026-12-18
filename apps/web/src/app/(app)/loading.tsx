import { BrandLogoFill } from "@/components/brand-progress";

/** Shown inside the app shell while a page waits for its data: the Liquid Fill Loader (A250). */
export default function Loading() {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="flex min-h-[60vh] items-center justify-center"
    >
      <BrandLogoFill />
      <span className="sr-only">Loading…</span>
    </div>
  );
}

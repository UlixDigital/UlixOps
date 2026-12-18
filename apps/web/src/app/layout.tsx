import type { Metadata } from "next";
import { Inter, Poppins } from "next/font/google";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
// Loading-overlay progress bar only (A244).
const poppins = Poppins({ subsets: ["latin"], weight: ["500", "600"], variable: "--font-poppins" });

export const metadata: Metadata = {
  title: "UlixOPS",
  description: "Ulix Digital's secure WordPress operations hub.",
  robots: { index: false, follow: false },
  icons: {
    icon: [{ url: "/brand/ulixops-mark.png", type: "image/png" }],
    apple: [{ url: "/apple-icon.png", type: "image/png" }],
  },
};

// Every page renders per request so the CSP nonce from src/proxy.ts reaches every script.
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html
      lang="en"
      className={cn(inter.variable, poppins.variable, "dark")}
      suppressHydrationWarning
    >
      <body className="font-mac antialiased">{children}</body>
    </html>
  );
}

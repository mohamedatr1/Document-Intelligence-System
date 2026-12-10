import type { Metadata } from "next";
import "./globals.css";
import { getCspNonce } from "@/lib/csp";

export const metadata: Metadata = {
  title: "Document Intelligence — processing, extraction & verification",
  description: "Enterprise document processing platform with evidence-backed extraction, validation and human review.",
  icons: {
    icon: "/favicon.svg",
  },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = await getCspNonce();
  return (
    <html lang="en" {...(nonce ? { "data-csp-nonce-present": "true" } : {})}>
      <body>{children}</body>
    </html>
  );
}

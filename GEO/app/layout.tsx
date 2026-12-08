import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "LLM SEO Auditor",
  description: "See how ready your website is to be found and cited by ChatGPT, Claude, Perplexity and other AI search engines.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

import type { Metadata } from "next";
import { Geologica } from "next/font/google";
import "./globals.css";

// Variable font; headlines use its sharpness (SHRP) axis.
const geologica = Geologica({ subsets: ["latin"], axes: ["SHRP"], variable: "--font-geologica" });

export const metadata: Metadata = {
  title: "NeuraLocus: get cited by AI search",
  description: "See how ready your website is to be found and cited by ChatGPT, Claude, Perplexity and other AI search engines.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={geologica.variable}>
      <body>{children}</body>
    </html>
  );
}

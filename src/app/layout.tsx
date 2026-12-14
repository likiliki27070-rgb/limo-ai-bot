import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "LIMO – Automated Task & Reward Platform",
  description: "Discover. Solve. Submit. Earn. Automated problem-solving, verification, submission, and UPI reward management.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#070a0f] text-slate-100 antialiased selection:bg-emerald-500/30 selection:text-emerald-200">
        {children}
      </body>
    </html>
  );
}

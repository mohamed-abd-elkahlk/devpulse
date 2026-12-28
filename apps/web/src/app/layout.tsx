import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Providers } from "../components/providers.js";
import "./globals.css";

export const metadata: Metadata = {
  title: "DevPulse",
  description: "Project and issue tracker with live updates",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        {/* Apply the stored theme before first paint (no flash). */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "try{var t=localStorage.getItem('dp-theme');if(t==='dark'||(!t&&matchMedia('(prefers-color-scheme: dark)').matches))document.documentElement.classList.add('dark')}catch(e){}",
          }}
        />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}

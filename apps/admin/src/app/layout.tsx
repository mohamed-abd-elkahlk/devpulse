import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Providers } from "../components/providers.js";
import "./globals.css";

export const metadata: Metadata = {
  title: "DevPulse Admin",
  description: "Operations view: jobs, webhook events, health",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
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

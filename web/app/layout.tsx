import { QueryProvider } from '@/components/query-provider';
import { ThemeProvider } from '@/components/theme-provider';
import { APP_TITLE, LOGO_SRC } from '@/lib/constants';
import type { Metadata } from 'next';
import type React from 'react';
import '@fontsource/lato/400.css';
import '@fontsource/lato/700.css';
import './globals.css';
import './legacy.css';


export const metadata: Metadata = {
  title: APP_TITLE,
  description: 'Email your own book: campaigns you build and approve in Cortex Code, sent from your own Gmail and tracked here.',
  icons: { icon: LOGO_SRC },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <ThemeProvider>
          <QueryProvider>{children}</QueryProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}

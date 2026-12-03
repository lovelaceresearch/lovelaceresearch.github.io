// Every page of the site is a static file in public/ (emex, tools), served through the rewrites in next.config.ts.
// This layout only wraps Next's own 404 page.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

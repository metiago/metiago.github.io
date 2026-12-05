
import TopBar from "./components/TopBar";
import "./styles/globals.scss";
import Footer from './components/Footer';
import { siteUrl } from './lib/site';

const description = 'Specialized enterprise software engineering services focused on Java development, backend architecture, distributed systems, and scalable software solutions.';

export const metadata = {
  metadataBase: new URL(siteUrl),
  title: { default: 'Mefor Systems | Enterprise Software Engineering & Consulting', template: '%s | Mefor Systems' },
  description,
  alternates: { canonical: '/' },
  openGraph: { type: 'website', locale: 'en_US', siteName: 'Mefor Systems', title: 'Mefor Systems | Enterprise Software Engineering & Consulting', description, url: '/' },
  twitter: { card: 'summary', title: 'Mefor Systems | Enterprise Software Engineering & Consulting', description },
  robots: { index: true, follow: true },
  icons: { icon: '/icon.svg' },
};

export default function RootLayout({ children }) {
  const organization = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'Mefor Systems LLC',
    url: siteUrl,
    description,
  };

  return (
    <html lang="en-US">
      <body>
        <a href="#main-content" className="skip-link">Skip to content</a>
        <TopBar />
        <main id="main-content" className="site-main container">
          {children}
        </main>
        <Footer />
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(organization).replace(/</g, '\\u003c') }} />
      </body>
    </html>
  );
}

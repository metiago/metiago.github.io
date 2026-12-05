
import TopBar from "./components/TopBar";
import "./styles/globals.scss";
import Footer from './components/Footer';
import { siteUrl } from './lib/site';

const description = 'Hands-on senior Java and backend engineering for enterprise systems, integrations, and modernization. Work with Mefor Systems directly or through a consulting partner.';

export const metadata = {
  metadataBase: new URL(siteUrl),
  title: { default: 'Mefor Systems | Senior Enterprise Backend Engineering', template: '%s | Mefor Systems' },
  description,
  alternates: { canonical: '/' },
  openGraph: { type: 'website', locale: 'en_US', siteName: 'Mefor Systems', title: 'Mefor Systems | Senior Enterprise Backend Engineering', description, url: '/' },
  twitter: { card: 'summary', title: 'Mefor Systems | Senior Enterprise Backend Engineering', description },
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

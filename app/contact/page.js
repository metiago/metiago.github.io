import ContactForm from '../components/ContactForm';

export const metadata = { title: 'Contact', description: 'Contact Mefor Systems LLC to discuss enterprise Java, backend engineering, architecture, or consulting requirements.', alternates: { canonical: '/contact' }, openGraph: { title: 'Contact | Mefor Systems', url: '/contact' } };

export default function ContactPage() {
  return <div className="interior-page contact-page"><header className="interior-header"><p className="eyebrow">Contact</p><h1>Let’s Discuss Your Engineering Needs.</h1><p>Looking for experienced enterprise software engineering support? Get in touch to discuss your project or consulting requirements.</p></header><div className="contact-layout"><div className="contact-aside"><p className="eyebrow">Start with the context</p><h2>Tell us what you’re working on.</h2><p>Share the business need, technical environment, and where engineering support would be most useful. A focused conversation is the best place to begin.</p></div><ContactForm /></div></div>;
}

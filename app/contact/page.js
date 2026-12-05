import ContactForm from '../components/ContactForm';

export const metadata = { title: 'Contact', description: 'Contact Mefor Systems LLC about direct enterprise projects, consulting partnerships, and senior Java backend engineering.', alternates: { canonical: '/contact' }, openGraph: { title: 'Contact | Mefor Systems', url: '/contact' } };

export default function ContactPage() {
  return <div className="interior-page contact-page"><header className="interior-header"><p className="eyebrow">Contact</p><h1>Let’s Discuss Your Engineering Needs.</h1><p>Tell us about a direct enterprise project, a consulting partnership, or a team that needs senior Java and backend engineering support.</p></header><div className="contact-layout"><div className="contact-aside"><p className="eyebrow">Start with the context</p><h2>Tell us what you’re working on.</h2><p>Share the business need, technical environment, and where engineering support would be most useful. We can work within an existing team or on a defined project.</p></div><ContactForm /></div></div>;
}

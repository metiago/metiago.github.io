import Link from 'next/link';
import { services } from '../lib/company';

export const metadata = { title: 'Services', description: 'Hands-on enterprise Java development, backend engineering, system integration, and software modernization from Mefor Systems.', alternates: { canonical: '/services' }, openGraph: { title: 'Services | Mefor Systems', url: '/services' } };

export default function ServicesPage() {
  return <div className="interior-page"><header className="interior-header"><p className="eyebrow">Services</p><h1>Engineering support for complex software.</h1><p>Hands-on Java and backend engineering for enterprise systems, integrations, and modernization projects. We work within your delivery team or alongside your consulting partner.</p></header><div className="service-list">{services.map((service) => <section className="service-row" key={service.number} aria-labelledby={`service-${service.number}`}><span className="item-index">{service.number}</span><div><h2 id={`service-${service.number}`}>{service.title}</h2><p>{service.description}</p></div><ul>{service.details.map((detail) => <li key={detail}>{detail}</li>)}</ul></section>)}</div><div className="interior-cta"><h2>Need focused engineering support?</h2><p>Share the context and goals of your project.</p><Link className="button button-primary" href="/contact">Discuss a Project <span aria-hidden="true">↗</span></Link></div></div>;
}

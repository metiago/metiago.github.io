import Link from 'next/link';
import ArchitectureGraphic from './components/ArchitectureGraphic';
import { industries, services } from './lib/company';

export default function Home() {
  return (
    <>
      <section className="hero" aria-labelledby="home-title">
        <div className="hero-copy">
          <p className="eyebrow">Specialized Enterprise Software Engineering</p>
          <h1 id="home-title">Engineering Reliable Software for Complex Business Environments.</h1>
          <p className="hero-lead">Mefor Systems provides specialized software engineering and consulting services focused on enterprise Java development, backend architecture, and scalable software solutions.</p>
          <div className="hero-actions">
            <Link className="button button-primary" href="/contact">Discuss a Project <span aria-hidden="true">↗</span></Link>
            <Link className="button button-on-dark" href="/expertise">Explore Our Expertise <span aria-hidden="true">→</span></Link>
          </div>
        </div>
        <ArchitectureGraphic />
      </section>

      <section className="corporate-section intro-section" aria-labelledby="intro-title">
        <div className="section-heading"><p className="eyebrow">The company</p><h2 id="intro-title">Focused engineering for complex systems.</h2></div>
        <div className="section-body"><p>Mefor Systems is a founder-led software engineering consultancy. We work on the backend systems, integrations, and architectural decisions that help enterprise software remain dependable and maintainable.</p><Link className="text-link" href="/about">About Mefor Systems <span aria-hidden="true">→</span></Link></div>
      </section>

      <section className="corporate-section section-tinted" aria-labelledby="capabilities-title">
        <div className="section-heading-wide"><div><p className="eyebrow">What we do</p><h2 id="capabilities-title">Engineering capabilities</h2></div><p>Specialized support across the lifecycle of enterprise backend software.</p></div>
        <div className="capability-grid">{services.slice(0, 4).map((service) => <article className="capability-item" key={service.number}><span className="item-index">{service.number}</span><h3>{service.title}</h3><p>{service.description}</p></article>)}</div>
        <Link className="text-link" href="/services">View all services <span aria-hidden="true">→</span></Link>
      </section>

      <section className="corporate-section expertise-preview" aria-labelledby="expertise-title">
        <div className="section-heading"><p className="eyebrow">Technical focus</p><h2 id="expertise-title">Built around the enterprise backend.</h2></div>
        <div className="section-body"><p>Our work centers on Java ecosystems, service design, system integration, and the practical architecture required to maintain software over time.</p><div className="expertise-tags" aria-label="Areas of focus"><span>Java & Spring</span><span>Backend architecture</span><span>Distributed services</span><span>System integration</span></div><Link className="text-link" href="/expertise">Explore expertise <span aria-hidden="true">→</span></Link></div>
      </section>

      <section className="corporate-section section-tinted" aria-labelledby="industries-title">
        <div className="section-heading-wide"><div><p className="eyebrow">Where we work</p><h2 id="industries-title">Complex business environments</h2></div><p>Engineering solutions for organizations operating in complex, business-critical technology environments.</p></div>
        <div className="industry-grid">{industries.map((industry) => <article key={industry.title}><h3>{industry.title}</h3><p>{industry.description}</p></article>)}</div>
      </section>

      <section className="corporate-section why-section" aria-labelledby="why-title"><div className="section-heading"><p className="eyebrow">Why Mefor Systems</p><h2 id="why-title">A direct, practical engineering partnership.</h2></div><div className="section-body"><p>Work directly with a specialized engineer on the technical problem at hand. We favor clear communication, maintainable implementation, and decisions grounded in business requirements.</p><p>Our boutique structure keeps the engagement focused and the technical conversation close to the work.</p></div></section>

      <section className="contact-banner" aria-labelledby="home-contact-title"><div><p className="eyebrow">Start a conversation</p><h2 id="home-contact-title">Let’s discuss your engineering needs.</h2><p>Tell us about your backend, architecture, or modernization challenge.</p></div><Link className="button button-light" href="/contact">Discuss a Project <span aria-hidden="true">↗</span></Link></section>
    </>
  );
}

import Link from 'next/link';
import ArchitectureGraphic from './components/ArchitectureGraphic';
import { industries, services } from './lib/company';

const engagementModels = [
  {
    number: '01',
    title: 'Direct Enterprise Engagements',
    description: 'Work directly with your engineering organization as an independent software development partner, contributing to backend systems, integrations, modernization initiatives, and day-to-day engineering delivery.',
  },
  {
    number: '02',
    title: 'Consulting Partner Engagements',
    description: 'Support consulting firms, implementation partners, and staffing organizations as a Corp-to-Corp vendor, providing senior Java and backend engineering expertise for client projects.',
  },
  {
    number: '03',
    title: 'Project-Based Delivery',
    description: 'Assist with backend development, API integrations, cloud initiatives, and legacy modernization through flexible project-based engagements.',
  },
];

const audiences = [
  'Consulting Firms',
  'Enterprise Organizations',
  'Technology Companies',
  'Startups and Scale-Ups',
  'Product Engineering Teams',
];

const typicalEngagements = [
  'Senior Java / Spring Boot Development',
  'Backend API Development',
  'Cloud-Native Applications',
  'System Integration Projects',
  'Legacy System Modernization',
  'Enterprise Application Maintenance',
  'Technical Leadership Within Delivery Teams',
];

export default function Home() {
  return (
    <>
      <section className="hero" aria-labelledby="home-title">
        <div className="hero-copy">
          <p className="eyebrow">Enterprise Software Engineering</p>
          <h1 id="home-title">Senior backend engineering for enterprise systems.</h1>
          <p className="hero-lead">Mefor Systems is a trusted software engineering partner for enterprise systems, modernization initiatives, and backend development. We bring hands-on Java expertise into your team and deliver dependable software alongside your engineers.</p>
          <div className="hero-actions">
            <Link className="button button-primary" href="/contact">Discuss a Project <span aria-hidden="true">↗</span></Link>
            <Link className="button button-on-dark" href="/expertise">Explore Our Expertise <span aria-hidden="true">→</span></Link>
          </div>
        </div>
        <ArchitectureGraphic />
      </section>

      <section className="corporate-section intro-section" aria-labelledby="intro-title">
        <div className="section-heading"><p className="eyebrow">The company</p><h2 id="intro-title">Focused engineering for complex systems.</h2></div>
        <div className="section-body"><p>Mefor Systems is a founder-led software engineering company. We provide hands-on senior backend engineering, system integrations, and practical architecture for modern enterprise applications. Our focus is delivering dependable, maintainable, and scalable software that supports real business needs.</p><Link className="text-link" href="/about">About Mefor Systems <span aria-hidden="true">→</span></Link></div>
      </section>

      <section className="corporate-section section-tinted" aria-labelledby="capabilities-title">
        <div className="section-heading-wide"><div><p className="eyebrow">What we do</p><h2 id="capabilities-title">Engineering capabilities</h2></div><p>Hands-on support across the lifecycle of enterprise backend software.</p></div>
        <div className="capability-grid">{services.slice(0, 4).map((service) => <article className="capability-item" key={service.number}><span className="item-index">{service.number}</span><h3>{service.title}</h3><p>{service.description}</p></article>)}</div>
        <Link className="text-link" href="/services">View all services <span aria-hidden="true">→</span></Link>
      </section>

      <section className="corporate-section expertise-preview" aria-labelledby="expertise-title">
        <div className="section-heading"><p className="eyebrow">Technical focus</p><h2 id="expertise-title">Built around the enterprise backend.</h2></div>
        <div className="section-body"><p>Our work centers on Java ecosystems, service development, system integration, and practical architecture that keeps software maintainable over time.</p><div className="expertise-tags" aria-label="Areas of focus"><span>Java &amp; Spring</span><span>Backend development</span><span>Distributed services</span><span>System integration</span></div><Link className="text-link" href="/expertise">Explore expertise <span aria-hidden="true">→</span></Link></div>
      </section>

      <section className="corporate-section section-tinted" aria-labelledby="industries-title">
        <div className="section-heading-wide"><div><p className="eyebrow">Where we work</p><h2 id="industries-title">Complex business environments</h2></div><p>Engineering support for organizations operating business-critical software.</p></div>
        <div className="industry-grid">{industries.map((industry) => <article key={industry.title}><h3>{industry.title}</h3><p>{industry.description}</p></article>)}</div>
      </section>

      <section className="corporate-section why-section" aria-labelledby="why-title"><div className="section-heading"><p className="eyebrow">Why Mefor Systems</p><h2 id="why-title">A direct, practical engineering partnership.</h2></div><div className="section-body"><p>Work directly with an experienced engineering partner who integrates into your existing workflows, repositories, and delivery cadence from day one.</p><p>We favor clear communication, maintainable implementation, and decisions grounded in business requirements.</p></div></section>

      <section className="corporate-section section-tinted" aria-labelledby="engagement-title">
        <div className="section-heading-wide"><div><p className="eyebrow">Ways to work together</p><h2 id="engagement-title">Engagement Models</h2></div><p>Flexible ways to collaborate with enterprise organizations, consulting firms, and technology teams.</p></div>
        <div className="engagement-grid">{engagementModels.map((model) => <article className="engagement-card" key={model.number}><span className="item-index">{model.number}</span><h3>{model.title}</h3><p>{model.description}</p></article>)}</div>
      </section>

      <section className="corporate-section" aria-labelledby="audiences-title">
        <div className="section-heading-wide"><div><p className="eyebrow">Our partners</p><h2 id="audiences-title">Who We Work With</h2></div><p>We support organizations that need experienced software engineering expertise for delivery, modernization, and long-term platform evolution.</p></div>
        <ul className="simple-grid-list">{audiences.map((audience) => <li key={audience}>{audience}</li>)}</ul>
      </section>

      <section className="corporate-section section-tinted" aria-labelledby="typical-title">
        <div className="section-heading-wide"><div><p className="eyebrow">Where we contribute</p><h2 id="typical-title">Typical Engagements</h2></div><p>Practical engineering work for teams building and maintaining enterprise software.</p></div>
        <ul className="simple-grid-list">{typicalEngagements.map((engagement) => <li key={engagement}>{engagement}</li>)}</ul>
      </section>

      <section className="contact-banner" aria-labelledby="home-contact-title"><div><p className="eyebrow">Start a conversation</p><h2 id="home-contact-title">Let’s discuss your engineering needs.</h2><p>Tell us about your backend, integration, or modernization project.</p></div><Link className="button button-light" href="/contact">Discuss a Project <span aria-hidden="true">↗</span></Link></section>
    </>
  );
}

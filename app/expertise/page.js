import Link from 'next/link';

export const metadata = { title: 'Expertise', description: 'Mefor Systems focuses on enterprise Java, backend architecture, distributed services, and system integration.', alternates: { canonical: '/expertise' }, openGraph: { title: 'Expertise | Mefor Systems', url: '/expertise' } };

const focus = [
  { number: '01', title: 'Enterprise backend', description: 'Java and Spring applications, API design, and backend implementation for established software environments.' },
  { number: '02', title: 'Software architecture', description: 'Service boundaries, integration patterns, and architecture decisions that support change over time.' },
  { number: '03', title: 'Distributed systems', description: 'Design considerations for communication, reliability, and maintainability across multiple services.' },
  { number: '04', title: 'Software modernization', description: 'Incremental codebase and architecture improvements for existing enterprise applications.' },
];

export default function ExpertisePage() {
  return <div className="interior-page"><header className="interior-header"><p className="eyebrow">Technical expertise</p><h1>Depth where enterprise systems need it.</h1><p>Our work is centered on the backend: building services, connecting systems, and making architectural decisions with long-term maintainability in mind.</p></header><div className="expertise-list">{focus.map((area) => <section key={area.number}><span className="item-index">{area.number}</span><h2>{area.title}</h2><p>{area.description}</p></section>)}</div><div className="interior-cta"><h2>Have a specific technical challenge?</h2><p>Start with the problem and the environment it needs to work in.</p><Link className="button button-primary" href="/contact">Discuss a Project <span aria-hidden="true">↗</span></Link></div></div>;
}

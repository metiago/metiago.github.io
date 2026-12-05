import Link from 'next/link';

const Footer = () => (
  <footer className="site-footer">
    <div className="container footer-main">
      <div><Link className="footer-brand" href="/">Mefor Systems LLC</Link><p>Senior Java and backend engineering for enterprise teams.</p></div>
      <nav aria-label="Footer navigation"><Link href="/">Home</Link><Link href="/services">Services</Link><Link href="/expertise">Expertise</Link><Link href="/about">About</Link><Link href="/contact">Contact</Link></nav>
    </div>
    <div className="container footer-bottom"><p>&copy; {new Date().getFullYear()} Mefor Systems LLC. All rights reserved.</p></div>
  </footer>
);

export default Footer;

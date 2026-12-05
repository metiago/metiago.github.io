import Link from 'next/link';
import FooterSnippetsLink from './FooterSnippetsLink';

const Footer = () => (
  <footer className="site-footer">
    <div className="container footer-main">
      <div><Link className="footer-brand" href="/">Mefor Systems LLC</Link><p>Enterprise Software Engineering &amp; Consulting</p></div>
      <nav aria-label="Footer navigation"><Link href="/">Home</Link><Link href="/services">Services</Link><Link href="/expertise">Expertise</Link><Link href="/about">About</Link><Link href="/contact">Contact</Link><FooterSnippetsLink /></nav>
    </div>
    <div className="container footer-bottom"><p>&copy; {new Date().getFullYear()} Mefor Systems LLC. All rights reserved.</p></div>
  </footer>
);

export default Footer;

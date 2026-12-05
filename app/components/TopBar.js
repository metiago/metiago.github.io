"use client";

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Container, Nav, Navbar } from 'react-bootstrap';

const TopBar = () => {
  const pathname = usePathname();
  const [expanded, setExpanded] = useState(false);
  const [isDarkMode, setIsDarkMode] = useState(false);

  useEffect(() => {
    const currentTheme = localStorage.getItem('theme') || 'light';
    setIsDarkMode(currentTheme === 'dark');
    document.body.setAttribute('data-bs-theme', currentTheme);
  }, []);

  const toggleTheme = () => {
    const newTheme = isDarkMode ? 'light' : 'dark';
    setIsDarkMode(!isDarkMode);
    document.body.setAttribute('data-bs-theme', newTheme);
    localStorage.setItem('theme', newTheme);
  };

  const navigation = [
    { href: '/', label: 'Home' },
    { href: '/services', label: 'Services' },
    { href: '/expertise', label: 'Expertise' },
    { href: '/about', label: 'About' },
    { href: '/contact', label: 'Contact' },
  ];

  return (
    <Navbar expand="lg" expanded={expanded} onToggle={setExpanded} className="site-navbar">
      <Container>
        <Navbar.Brand as={Link} href="/" onClick={() => setExpanded(false)} className="brand-lockup" aria-label="Mefor Systems home"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span>Mefor<span className="brand-system">Systems</span></span></Navbar.Brand>
        <Navbar.Collapse id="site-navigation">
          <Nav className="site-nav ms-lg-auto" aria-label="Main navigation">
            {navigation.map(({ href, label }) => {
              const active = pathname === href;
              return <Nav.Item key={href}><Nav.Link as={Link} href={href} active={active} aria-current={active ? 'page' : undefined} onClick={() => setExpanded(false)}>{label}</Nav.Link></Nav.Item>;
            })}
          </Nav>
          <div className="site-actions">
            <Link className="button button-primary nav-cta" href="/contact" onClick={() => setExpanded(false)}>Discuss a Project <span aria-hidden="true">↗</span></Link>
          </div>
        </Navbar.Collapse>
        <div className="site-header-controls">
          <Navbar.Toggle aria-controls="site-navigation" aria-label={expanded ? 'Close navigation' : 'Open navigation'} />
          <button type="button" className="theme-toggle" onClick={toggleTheme} aria-label={isDarkMode ? 'Switch to light theme' : 'Switch to dark theme'} title={isDarkMode ? 'Switch to light theme' : 'Switch to dark theme'}>
            <i className={`bi ${isDarkMode ? 'bi-moon' : 'bi-sun'}`} aria-hidden="true" />
          </button>
        </div>
      </Container>
    </Navbar>
  );
};

export default TopBar;

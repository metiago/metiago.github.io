"use client"
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button, Container, Form, Nav, Navbar } from 'react-bootstrap';
import { getSupabaseClient } from '../lib/supabase';

const TopBar = () => {

  const supabase = getSupabaseClient();
  const pathname = usePathname();
  const [expanded, setExpanded] = useState(false);
  const [isDarkMode, setIsDarkMode] = useState(false);
  const [session, setSession] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    const currentTheme = localStorage.getItem('theme') || 'light';
    setIsDarkMode(currentTheme === 'dark');
    document.body.setAttribute('data-bs-theme', currentTheme);
  }, []);

  useEffect(() => {
    if (!supabase) {
      return undefined;
    }

    let active = true;
    let authEventSeen = false;
    void supabase.auth.getSession().then(({ data, error }) => {
      if (active && !authEventSeen) setSession(error ? null : data.session);
    }).catch(() => {
      if (active && !authEventSeen) setSession(null);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, currentSession) => {
      if (!active) return;
      authEventSeen = true;
      setSession(currentSession);
      if (currentSession) {
        setEmail('');
        setPassword('');
        setAuthError('');
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [supabase]);

  const toggleTheme = () => {
    const newTheme = isDarkMode ? 'light' : 'dark';
    setIsDarkMode(!isDarkMode);
    document.body.setAttribute('data-bs-theme', newTheme);
    localStorage.setItem('theme', newTheme);
  };

  async function handleSignIn(event) {
    event.preventDefault();
    setAuthError('');

    if (!supabase) {
      setAuthError('Login is currently unavailable.');
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();

    if (!normalizedEmail) {
      setAuthError('Enter your email address.');
      return;
    }

    if (!password) {
      setAuthError('Enter your password.');
      return;
    }

    setIsSigningIn(true);

    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password,
      });

      if (error) {
        setAuthError('Invalid email or password.');
        return;
      }

      setEmail('');
      setPassword('');
    } catch {
      setAuthError('Unable to log in. Please try again.');
    } finally {
      setIsSigningIn(false);
    }
  }

  async function handleSignOut() {
    if (!supabase) {
      return;
    }

    await supabase.auth.signOut();
  }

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
        <Navbar.Toggle aria-controls="site-navigation" aria-label={expanded ? 'Close navigation' : 'Open navigation'} />
        <Navbar.Collapse id="site-navigation">
          <Nav className="site-nav ms-lg-auto" aria-label="Main navigation">
            {navigation.map(({ href, label }) => {
              const active = pathname === href;
              return <Nav.Item key={href}><Nav.Link as={Link} href={href} active={active} aria-current={active ? 'page' : undefined} onClick={() => setExpanded(false)}>{label}</Nav.Link></Nav.Item>;
            })}
          </Nav>
          <div className="site-actions">
            <Link className="button button-primary nav-cta" href="/contact" onClick={() => setExpanded(false)}>Discuss a Project <span aria-hidden="true">↗</span></Link>
            <details className="account-menu">
              <summary aria-label="Site tools" title="Site tools"><i className="bi bi-three-dots" aria-hidden="true" /></summary>
              <div className="account-panel">
                <p className="account-heading">Site tools</p>
                {session && <Link href="/snippets" onClick={() => setExpanded(false)}>Snippets</Link>}
                <button type="button" onClick={toggleTheme}>{isDarkMode ? 'Use light theme' : 'Use dark theme'}</button>
                {!session ? (
                  <Form onSubmit={handleSignIn} className="login-form">
                    <p>Editor access</p>
                    <Form.Label htmlFor="editor-email">Email</Form.Label>
                    <Form.Control id="editor-email" type="email" value={email} onChange={(event) => { setEmail(event.target.value); setAuthError(''); }} autoComplete="email" size="sm" />
                    <Form.Label htmlFor="editor-password">Password</Form.Label>
                    <Form.Control id="editor-password" type="password" value={password} onChange={(event) => { setPassword(event.target.value); setAuthError(''); }} autoComplete="current-password" size="sm" />
                    <Button type="submit" variant="outline-secondary" size="sm" disabled={isSigningIn || !supabase}>{isSigningIn ? 'Signing in...' : 'Sign in'}</Button>
                    {authError && <span className="text-danger small" role="alert">{authError}</span>}
                  </Form>
                ) : <Button type="button" variant="outline-secondary" size="sm" onClick={handleSignOut}>Sign out</Button>}
              </div>
            </details>
          </div>
        </Navbar.Collapse>
      </Container>
    </Navbar>
  );
}

export default TopBar;

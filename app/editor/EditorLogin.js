"use client";

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button, Form } from 'react-bootstrap';
import { getSupabaseClient } from '../lib/supabase';

const supabase = getSupabaseClient();

export default function EditorLogin() {
  const [session, setSession] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState('');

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
  }, []);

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

  return (
    <section className="editor-card" aria-label="Editor sign in">
      {session ? (
        <div className="editor-signed-in">
          <p>You are signed in.</p>
          <div className="editor-actions">
            <Link className="button button-primary" href="/snippets">Open snippets</Link>
            <Button type="button" variant="outline-secondary" onClick={handleSignOut}>Sign out</Button>
          </div>
        </div>
      ) : (
        <Form onSubmit={handleSignIn} className="editor-login-form">
          <Form.Label htmlFor="editor-email">Email</Form.Label>
          <Form.Control id="editor-email" type="email" value={email} onChange={(event) => { setEmail(event.target.value); setAuthError(''); }} autoComplete="email" />
          <Form.Label htmlFor="editor-password">Password</Form.Label>
          <Form.Control id="editor-password" type="password" value={password} onChange={(event) => { setPassword(event.target.value); setAuthError(''); }} autoComplete="current-password" />
          <Button type="submit" variant="primary" disabled={isSigningIn || !supabase}>{isSigningIn ? 'Signing in...' : 'Sign in'}</Button>
          {authError && <span className="text-danger small" role="alert">{authError}</span>}
        </Form>
      )}
    </section>
  );
}

"use client";

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { getSupabaseClient } from '../lib/supabase';

const supabase = getSupabaseClient();

export default function FooterSnippetsLink() {
  const [isSignedIn, setIsSignedIn] = useState(false);

  useEffect(() => {
    if (!supabase) return undefined;

    let active = true;
    let authEventSeen = false;
    void supabase.auth.getSession().then(({ data, error }) => {
      if (active && !authEventSeen) setIsSignedIn(!error && Boolean(data.session));
    }).catch(() => {
      if (active && !authEventSeen) setIsSignedIn(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!active) return;
      authEventSeen = true;
      setIsSignedIn(Boolean(session));
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  return isSignedIn ? <Link href="/snippets">Snippets</Link> : null;
}

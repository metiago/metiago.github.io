import { siteUrl } from './lib/site';

export const dynamic = 'force-static';

export default function sitemap() {
  return ['', '/services', '/expertise', '/about', '/contact'].map((path) => ({ url: `${siteUrl}${path}`, changeFrequency: 'monthly', priority: path ? 0.7 : 1 }));
}

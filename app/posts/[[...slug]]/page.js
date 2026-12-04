import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getPostBySlug, getAllPosts } from '../../services/posts.js';
import markdownToHtml from '../../services/markdownToHtml';
import Post from '@/app/components/Post';

export async function generateStaticParams() {
  const posts = (await getAllPosts()).filter((post) => !post.draft);
  return [{ slug: [] }, ...posts.map((post) => ({ slug: [post.slug] }))];
}

export async function generateMetadata({ params }) {
  const { slug } = await params;
  if (!slug?.length) return { title: 'Posts', robots: { index: false, follow: true } };
  if (slug.length !== 1) return {};
  const post = await getPostBySlug(slug[0]);
  return { title: post.title, description: post.excerpt, alternates: { canonical: `/posts/${slug[0]}` } };
}

export default async function BlogPost({ params }) {
  const { slug } = await params;
  if (!slug?.length) {
    const hasPosts = (await getAllPosts()).some((post) => !post.draft);
    return (
      <div className="reading-width">
        <h1>Posts</h1>
        <p>{hasPosts ? <>Browse articles on the <Link href="/snippets">Snippets page</Link>.</> : 'No posts available yet.'}</p>
      </div>
    );
  }
  if (slug.length !== 1) notFound();

  const post = await getPostBySlug(slug[0]);
  const content = await markdownToHtml(post.content);
  return <Post title={post.title} date={post.date} content={content} category={post.category} author={post.author} />;
}

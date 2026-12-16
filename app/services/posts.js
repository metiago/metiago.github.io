import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';

const postsDirectory = path.join(process.cwd(), 'content', 'posts');

function normalizePost(slug, data) {
  return {
    ...data,
    slug,
    date: data.date instanceof Date ? data.date.toISOString().slice(0, 10) : data.date,
  };
}

export async function getAllPosts() {
  let entries;
  try {
    entries = await fs.readdir(postsDirectory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.md'));
  const posts = await Promise.all(files.map(async ({ name }) => {
    const source = await fs.readFile(path.join(postsDirectory, name), 'utf8');
    const { data } = matter(source);
    return normalizePost(name.slice(0, -3), data);
  }));

  return posts
    .filter((post) => post.date <= today)
    .sort((a, b) => new Date(b.date) - new Date(a.date));
}

export async function getPostBySlug(slug) {
  const source = await fs.readFile(path.join(postsDirectory, `${slug}.md`), 'utf8');
  const { data, content } = matter(source);
  return { ...normalizePost(slug, data), content };
}

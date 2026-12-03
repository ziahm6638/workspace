/** What every page in src/pages/<feature>/index.tsx receives. */
export interface PageProps {
  user: { name: string; email: string; handle: string };
}

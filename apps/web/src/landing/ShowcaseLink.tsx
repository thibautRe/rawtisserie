/**
 * A link into the showcase's share (`landing/handoff.ts`): inside the app on
 * rawtisserie.com, where the share is; to rawtisserie.com from anywhere else.
 */
import type { AnchorHTMLAttributes, Ref } from 'react';
import { Link } from 'react-router';
import { showcaseHref } from './handoff.ts';

export function ShowcaseLink({
  path,
  ref,
  ...props
}: { path: string; ref?: Ref<HTMLAnchorElement> } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const target = showcaseHref(path);
  return 'to' in target ? <Link ref={ref} to={target.to} {...props} /> : <a ref={ref} href={target.href} {...props} />;
}

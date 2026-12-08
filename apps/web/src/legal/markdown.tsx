/**
 * The little Markdown the legal pages are written in: `#` and `##` headings, paragraphs,
 * `- ` lists (continued by indented lines), **bold**, _italics_ and [links](…) (inside the
 * app through the router). Anything else is plain text.
 */
import { Box, Heading, Link as ChakraLink, List, Stack, Text } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { blocks } from './blocks.ts';

const INLINE = /\*\*(.+?)\*\*|_(.+?)_|\[(.+?)\]\((.+?)\)/g;

/** `text` with its bold, italics and links. */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = m.index;
    if (m[1] !== undefined) out.push(<strong key={key}>{m[1]}</strong>);
    else if (m[2] !== undefined) out.push(<em key={key}>{m[2]}</em>);
    else {
      const [label, href] = [m[3]!, m[4]!];
      out.push(
        <ChakraLink key={key} color="orange.fg" asChild>
          {href.startsWith('/') ? <Link to={href}>{label}</Link> : <a href={href}>{label}</a>}
        </ChakraLink>,
      );
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ source }: { source: string }) {
  return (
    <Stack gap="4" lineHeight="1.7">
      {blocks(source).map((b, i) =>
        b.kind === 'h1' ? (
          <Heading key={i} as="h1" fontSize={{ base: '3xl', md: '4xl' }} letterSpacing="-0.02em" lineHeight="1.15">
            {inline(b.text)}
          </Heading>
        ) : b.kind === 'h2' ? (
          <Heading key={i} as="h2" fontSize={{ base: 'xl', md: '2xl' }} letterSpacing="-0.01em" mt="6">
            {inline(b.text)}
          </Heading>
        ) : b.kind === 'ul' ? (
          <List.Root key={i} ps="5" gap="2">
            {b.items.map((item, j) => (
              <List.Item key={j}>{inline(item)}</List.Item>
            ))}
          </List.Root>
        ) : (
          <Text key={i} color="fg.muted">
            {inline(b.text)}
          </Text>
        ),
      )}
      <Box />
    </Stack>
  );
}

/**
 * The terms of service (`/terms`) and the privacy policy (`/privacy`): Markdown files
 * (`terms.md`, `privacy.md`) with the operator's details (`operator.ts`), on a page like
 * the landing page's, which follows the system's light or dark mode.
 */
import { Box, Container, Flex, HStack, Link as ChakraLink } from '@chakra-ui/react';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { LogoMark, Wordmark } from '../components/Logo.tsx';
import { useDocumentLook, useSystemLook } from '../lib/documentLook.ts';
import { APP_TITLE } from '../landing/copy.ts';
import { Markdown } from './markdown.tsx';
import { withOperator } from './operator.ts';
import privacy from './privacy.md?raw';
import terms from './terms.md?raw';

const DOCUMENTS = {
  terms: { title: 'Terms of service', source: terms },
  privacy: { title: 'Privacy policy', source: privacy },
} as const;

export function LegalPage({ doc }: { doc: keyof typeof DOCUMENTS }) {
  useDocumentLook(useSystemLook());
  const { title, source } = DOCUMENTS[doc];
  useEffect(() => {
    document.title = `${title} · RAWtisserie`;
    return () => void (document.title = APP_TITLE);
  }, [title]);
  return (
    <Box h="full" overflowY="auto" bg="bg">
      <Container maxW="3xl" py={{ base: '6', md: '10' }}>
        <Flex align="center" justify="space-between" mb={{ base: '8', md: '12' }} gap="4">
          <HStack gap="2" asChild>
            <Link to="/" aria-label="RAWtisserie">
              <LogoMark size={28} />
              <Wordmark fontSize="18px" />
            </Link>
          </HStack>
          <HStack gap="5" textStyle="sm">
            <ChakraLink asChild color={doc === 'terms' ? 'fg' : 'fg.muted'}>
              <Link to="/terms">Terms</Link>
            </ChakraLink>
            <ChakraLink asChild color={doc === 'privacy' ? 'fg' : 'fg.muted'}>
              <Link to="/privacy">Privacy</Link>
            </ChakraLink>
          </HStack>
        </Flex>
        <Markdown source={withOperator(source)} />
      </Container>
    </Box>
  );
}

export const TermsPage = () => <LegalPage doc="terms" />;
export const PrivacyPage = () => <LegalPage doc="privacy" />;

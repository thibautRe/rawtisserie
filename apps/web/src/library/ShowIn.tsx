import { Box, HStack, IconButton, Menu, Portal, Text, type TextProps } from '@chakra-ui/react';
import { Link, useLocation } from 'react-router';
import { Ellipsis, Filter, FolderOpen } from 'lucide-react';

/**
 * Where a tag or collection shown elsewhere than the library (the trash) may be shown:
 * there (a click), or in the library, from the row's menu (a link).
 */
export interface ShowIn {
  /** Where a click shows it, in the menu: "Show in the trash". */
  here: string;
}

/** A click that asks for another tab or window (Cmd/Ctrl, Shift, the middle button): the browser's. */
export const opensElsewhere = (e: React.MouseEvent) => e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0;

/**
 * A tag or collection that shows its photos: a link to this page with that filter alone,
 * so Cmd/Ctrl+click opens it in another tab; a plain click calls `onShow`, which may do
 * more (close the loupe, keep the sort).
 */
export function FilterLink({
  filterKey,
  value,
  onShow,
  children,
  ...text
}: {
  filterKey: 'tag' | 'collection';
  value: string;
  onShow: () => void;
} & TextProps) {
  const { pathname } = useLocation();
  return (
    <Text
      asChild
      textStyle="xs"
      truncate
      textAlign="start"
      cursor="pointer"
      _hover={{ textDecoration: 'underline' }}
      focusRing="outside"
      {...text}
    >
      <Link
        to={`${pathname}?${new URLSearchParams({ [filterKey]: value })}`}
        onClick={(e) => {
          if (opensElsewhere(e)) return;
          e.preventDefault();
          onShow();
        }}
      >
        {children}
      </Link>
    </Text>
  );
}

/** A tag's or collection's row, with `showIn`'s menu at its end when given (else the row alone). */
export function ShowInRow({
  showIn,
  onShow,
  name,
  filterKey,
  value,
  children,
  ...row
}: {
  showIn?: ShowIn;
  onShow: () => void;
  name: string;
  filterKey: 'tag' | 'collection';
  value: string;
  children: React.ReactNode;
} & React.ComponentProps<typeof HStack>) {
  if (!showIn)
    return (
      <HStack gap="1" {...row}>
        {children}
      </HStack>
    );
  return (
    <HStack gap="1" {...row}>
      {children}
      <Box flex="1" />
      <Menu.Root
        // "Show in the library" is a link (another tab with Cmd/Ctrl), which navigates itself.
        onSelect={({ value: item }) => item === 'here' && onShow()}
        positioning={{ placement: 'bottom-end' }}
      >
        <Menu.Trigger asChild>
          <IconButton
            size={{ base: 'sm', md: '2xs' }}
            variant="ghost"
            minW={{ md: '4' }}
            h={{ md: '4' }}
            flexShrink={0}
            color="fg.subtle"
            aria-label={`Show ${name}…`}
            title="Show…"
          >
            <Ellipsis />
          </IconButton>
        </Menu.Trigger>
        <Portal>
          <Menu.Positioner>
            <Menu.Content minW="44">
              <Menu.Item value="here">
                <Filter /> {showIn.here}
              </Menu.Item>
              <Menu.Item value="library" asChild>
                <Link to={`/?${new URLSearchParams({ [filterKey]: value })}`}>
                  <FolderOpen /> Show in the library
                </Link>
              </Menu.Item>
            </Menu.Content>
          </Menu.Positioner>
        </Portal>
      </Menu.Root>
    </HStack>
  );
}

import { Box, HStack, IconButton, Menu, Portal } from '@chakra-ui/react';
import { Ellipsis, Filter, FolderOpen } from 'lucide-react';

/**
 * Where a tag or collection shown elsewhere than the library (the trash) may be shown:
 * there (a click), or in the library, from the row's menu.
 */
export interface ShowIn {
  /** Where a click shows it, in the menu: "Show in the trash". */
  here: string;
  /** Show the library's photos with that tag, or in that collection. */
  library: (key: 'tag' | 'collection', value: string) => void;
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
        onSelect={({ value: item }) => (item === 'here' ? onShow() : showIn.library(filterKey, value))}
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
              <Menu.Item value="library">
                <FolderOpen /> Show in the library
              </Menu.Item>
            </Menu.Content>
          </Menu.Positioner>
        </Portal>
      </Menu.Root>
    </HStack>
  );
}

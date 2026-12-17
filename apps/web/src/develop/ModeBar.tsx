/**
 * The bar at the bottom of the controls while a mode has the image's clicks (crop, guides, a drawing
 * tool, picking from the image): what a click does, then the mode's buttons, the last one
 * leaving it (Apply, or Done when what it did is applied already). Modes are one at a
 * time: entering one leaves the others, keeping what they did (`DeveloperView`).
 */
import { Button, HStack, type StackProps, Text } from '@chakra-ui/react';
import { Check } from 'lucide-react';
import { type ReactNode, createContext, useContext } from 'react';

/**
 * Where the bars go: over the image (`false`), at the bottom of the controls (`column`,
 * inset there in the light theme: `DeveloperView`),
 * or on phones (roadmap 10.2) above the controls (`phone`). In the controls, they're as
 * wide as they are, wrapping; on phones, their buttons big enough for a finger.
 */
export const ModeBarCompact = createContext<false | 'column' | 'phone'>(false);

export function ModeBar({ hint, children, ...props }: { hint: ReactNode; children?: ReactNode } & StackProps) {
  const compact = useContext(ModeBarCompact);
  if (compact)
    return (
      <HStack
        bg="bg.panel"
        px="2"
        py="1.5"
        gap="1"
        flexWrap="wrap"
        justify="end"
        borderTopWidth={compact === 'phone' ? '1px' : undefined}
        css={compact === 'phone' ? { '& button': { minHeight: '9', paddingInline: '3' } } : undefined}
        {...props}
      >
        {/* Beside the buttons when they fit, else on a line of its own; the buttons together. */}
        {hint !== null && (
          <Text textStyle="xs" color="fg.muted" px="1" flex="1 0 auto" maxW="full">
            {hint}
          </Text>
        )}
        {/* Without a hint, what's in it takes the width (speed edit's slider). */}
        <HStack
          gap="1"
          flexWrap={hint === null ? 'nowrap' : 'wrap'}
          justify="end"
          ms="auto"
          flex={hint === null ? '1' : undefined}
          minW="0"
        >
          {children}
        </HStack>
      </HStack>
    );
  return (
    <HStack bg="bg.panel" p="2" borderRadius="md" boxShadow="lg" {...props}>
      <Text textStyle="xs" color="fg.muted" px="2">
        {hint}
      </Text>
      {children}
    </HStack>
  );
}

/** Leaves a mode whose changes are applied as they're made. */
export function ModeBarDone({ onClick, title }: { onClick: () => void; title?: string }) {
  return (
    <Button size="xs" colorPalette="orange" title={title} onClick={onClick}>
      <Check /> Done
    </Button>
  );
}

/**
 * The bar below the image while a mode has the image's clicks (crop, guides, a drawing
 * tool, picking from the image): what a click does, then the mode's buttons, the last one
 * leaving it (Apply, or Done when what it did is applied already). Modes are one at a
 * time: entering one leaves the others, keeping what they did (`DeveloperView`).
 */
import { Button, HStack, type StackProps, Text } from '@chakra-ui/react';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';

export function ModeBar({ hint, children, ...props }: { hint: ReactNode; children?: ReactNode } & StackProps) {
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

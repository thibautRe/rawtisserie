import { Portal, Tooltip, chakra } from '@chakra-ui/react';
import { Info } from 'lucide-react';
import { useState } from 'react';

/**
 * A small "i" that explains what's next to it in a tooltip: on hover, on keyboard
 * focus, and on a tap (touch screens have no hover). The icon only brightens on hover,
 * and the tooltip follows the colour mode (a panel, not the inverted default). `icon`
 * replaces the "i" (a badge that says what it is on hover).
 */
export function InfoTip({
  children,
  label = 'More about this',
  icon = <Info />,
}: {
  children: React.ReactNode;
  label?: string;
  icon?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip.Root open={open} onOpenChange={(e) => setOpen(e.open)} openDelay={200} closeOnPointerDown={false}>
      <Tooltip.Trigger asChild>
        <chakra.button
          type="button"
          aria-label={label}
          display="inline-flex"
          alignItems="center"
          p="0"
          bg="transparent"
          border="none"
          cursor="pointer"
          color="fg.subtle"
          transition="color 0.15s"
          _hover={{ color: 'fg' }}
          _focusVisible={{
            color: 'fg',
            outline: '2px solid',
            outlineColor: 'colorPalette.focusRing',
            outlineOffset: '1px',
          }}
          css={{ '& svg': { width: '3.5', height: '3.5' } }}
          onClick={() => setOpen((o) => !o)}
        >
          {icon}
        </chakra.button>
      </Tooltip.Trigger>
      <Portal>
        <Tooltip.Positioner>
          <Tooltip.Content
            maxW="64"
            textStyle="xs"
            bg="bg.panel"
            color="fg"
            borderWidth="1px"
            borderColor="border"
            boxShadow="md"
          >
            {children}
          </Tooltip.Content>
        </Tooltip.Positioner>
      </Portal>
    </Tooltip.Root>
  );
}

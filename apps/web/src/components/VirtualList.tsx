import { Box, type BoxProps } from '@chakra-ui/react';
import { type ReactNode, useState } from 'react';

/** Rows rendered beyond those in view, each way, so a quick scroll doesn't show blanks. */
const OVERSCAN = 6;

/**
 * A scrolling list of `count` rows of one height, rendering only those in view: for
 * lists that can run to thousands (an import's files). As tall as its rows, up to
 * `maxHeight`. `row(i)` renders row `i`, `rowHeight` pixels tall, with its own `key`.
 */
export function VirtualList({
  count,
  rowHeight,
  maxHeight,
  row,
  ...rest
}: {
  count: number;
  rowHeight: number;
  maxHeight: number;
  row: (index: number) => ReactNode;
} & Omit<BoxProps, 'children'>) {
  const [top, setTop] = useState(0);
  const height = Math.min(count * rowHeight, maxHeight);
  const first = Math.max(0, Math.floor(top / rowHeight) - OVERSCAN);
  const last = Math.min(count, Math.ceil((top + height) / rowHeight) + OVERSCAN);
  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) rows.push(row(i));
  return (
    <Box h={`${height}px`} overflowY="auto" onScroll={(e) => setTop(e.currentTarget.scrollTop)} {...rest}>
      <Box h={`${count * rowHeight}px`} position="relative">
        <Box position="absolute" top={`${first * rowHeight}px`} left="0" right="0">
          {rows}
        </Box>
      </Box>
    </Box>
  );
}

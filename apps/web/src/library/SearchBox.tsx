import { Input, InputGroup } from '@chakra-ui/react';
import { Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { HEADER_SIZE } from '../lib/headerSize.tsx';
import { EDIT_SHARE_PARAM, type LibrarySearch } from './useLibrarySearch.ts';

/** How long typing pauses before the search applies. */
export const SEARCH_DEBOUNCE_MS = 300;

/**
 * The library's search (`q`), as typed: it applies once typing pauses for
 * `SEARCH_DEBOUNCE_MS` (or on Enter), rather than a request per keystroke. A search is
 * for what's typed alone: the other filters go, and the sort goes back to the best
 * match (the grid goes back to the top: `PhotoGrid`'s `topKey`). Emptying the box
 * removes the search only. It shows the query the filters have, so one cleared
 * elsewhere (Clear all, a link to a tag, Back) leaves it too.
 */
export function SearchBox({ search }: { search: LibrarySearch }) {
  const q = search.params.get('q') ?? '';
  const [text, setText] = useState(q);
  // What was typed and not in the filters yet: the address follows in a transition, so
  // `q` may pass through each of them, which mustn't undo what's typed since.
  const sent = useRef<string[]>([]);
  // What's typed and waiting for a pause.
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const cancel = () => clearTimeout(pending.current);
  useEffect(() => {
    const i = sent.current.indexOf(q);
    if (i >= 0) sent.current = sent.current.slice(i + 1);
    else {
      // Changed elsewhere: that wins over what's typed and not sent.
      cancel();
      sent.current = [];
      setText(q);
    }
  }, [q]);
  useEffect(() => cancel, []);
  /** Search for `typed` (as typed, so the box keeps its spaces), unless it already is (`force`: Enter, anyway). */
  const searchFor = (typed: string, force = false) => {
    if (typed === q && !force) return;
    if (typed !== q) sent.current.push(typed);
    search.edit((next) => {
      if (!typed.trim()) {
        next.delete('q');
        return;
      }
      for (const k of [...new Set(next.keys())]) if (k !== EDIT_SHARE_PARAM) next.delete(k);
      next.set('q', typed);
    });
  };

  return (
    <InputGroup startElement={<Search size={14} />} maxW={{ md: 'xs' }} flex={{ base: '1', md: 'initial' }}>
      <Input
        size={HEADER_SIZE}
        placeholder="Search names, tags… or describe a photo"
        title={
          'Finds the words in file names, titles, tags and collections, and photos that look like what they ' +
          'describe. tag:, file:, camera:, lens: or collection: search that one field (quote what has spaces: ' +
          'tag:"New York")'
        }
        value={text}
        onChange={(e) => {
          const value = e.target.value;
          setText(value);
          cancel();
          pending.current = setTimeout(() => searchFor(value), SEARCH_DEBOUNCE_MS);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          cancel();
          searchFor(text, true);
        }}
      />
    </InputGroup>
  );
}

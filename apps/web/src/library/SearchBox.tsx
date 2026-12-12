import { Input, InputGroup } from '@chakra-ui/react';
import { Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { HEADER_SIZE } from '../lib/headerSize.tsx';
import { EDIT_SHARE_PARAM, type LibrarySearch } from './useLibrarySearch.ts';
import { isSortParam } from './sortParams.ts';

/** How long typing pauses before the search applies. */
export const SEARCH_DEBOUNCE_MS = 300;

/**
 * The library's search (`q`), as typed: it applies once typing pauses for
 * `SEARCH_DEBOUNCE_MS`, rather than a request per keystroke. It shows the query
 * the filters have, so one cleared elsewhere (Clear all, a link to a tag, Back) leaves it
 * too. Enter searches for what's typed alone: the other filters go, the sort stays.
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
          pending.current = setTimeout(() => {
            sent.current.push(value);
            search.set('q', value);
          }, SEARCH_DEBOUNCE_MS);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          cancel();
          const value = text.trim();
          sent.current.push(value);
          search.edit((next) => {
            for (const k of [...new Set(next.keys())]) if (!isSortParam(k) && k !== EDIT_SHARE_PARAM) next.delete(k);
            if (value) next.set('q', value);
          });
        }}
      />
    </InputGroup>
  );
}

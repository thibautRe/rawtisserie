import { Input, InputGroup } from '@chakra-ui/react';
import { Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { HEADER_SIZE } from '../lib/headerSize.ts';
import { EDIT_SHARE_PARAM, type LibrarySearch } from './useLibrarySearch.ts';

/**
 * The library's search (`q`), as typed: each change applies at once. It shows the query
 * the filters have, so one cleared elsewhere (Clear all, a link to a tag, Back) leaves it
 * too. Enter searches for what's typed alone: the other filters go, the sort stays.
 */
export function SearchBox({ search }: { search: LibrarySearch }) {
  const q = search.params.get('q') ?? '';
  const [text, setText] = useState(q);
  // What was typed and not in the filters yet: the address follows in a transition, so
  // `q` may pass through each of them, which mustn't undo what's typed since.
  const sent = useRef<string[]>([]);
  useEffect(() => {
    const i = sent.current.indexOf(q);
    if (i >= 0) sent.current = sent.current.slice(i + 1);
    else {
      sent.current = [];
      setText(q);
    }
  }, [q]);

  return (
    <InputGroup startElement={<Search size={14} />} maxW={{ md: 'xs' }} flex={{ base: '1', md: 'initial' }}>
      <Input
        size={HEADER_SIZE}
        placeholder="Search filename, title, tags…"
        value={text}
        onChange={(e) => {
          const value = e.target.value;
          setText(value);
          sent.current.push(value);
          search.set('q', value);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          const value = text.trim();
          sent.current.push(value);
          search.edit((next) => {
            for (const k of [...new Set(next.keys())]) if (k !== 'sort' && k !== EDIT_SHARE_PARAM) next.delete(k);
            if (value) next.set('q', value);
          });
        }}
      />
    </InputGroup>
  );
}

/**
 * The depth net in the browser (roadmap 4.23's runner): `DEPTH_MODEL` on the open photo,
 * as the server runs it (`apps/server/src/depth/model.ts`: the same file, input and output).
 */
import { DEPTH_MODEL } from '@rawtisserie/pipeline';
import { useEffect, useState } from 'react';
import type { EstimateDepth } from '../../api/depth.ts';
import type { DepthNet, RenderBackend } from '../renderBackend.ts';
import { netsSupported, runNet } from './nets.ts';

const depthNet: DepthNet = async (input) => {
  const { data } = await runNet({
    model: DEPTH_MODEL,
    input: 'pixel_values',
    data: input.pixels,
    dims: [1, 3, input.height, input.width],
    output: 'nearness',
  });
  return data;
};

/** Estimates `backend`'s open photo's depth map here (call it once `netsSupported`). */
export const estimateDepthWith =
  (backend: RenderBackend): EstimateDepth =>
  () =>
    backend.estimateDepth(depthNet);

/** Whether this browser runs the nets: null until known. */
export function useNetsSupported(): boolean | null {
  const [supported, setSupported] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void netsSupported().then((s) => live && setSupported(s));
    return () => {
      live = false;
    };
  }, []);
  return supported;
}

/**
 * The maps' nets in the browser (roadmap 4.23's runner): `MAP_MODELS` on the open photo,
 * as the server runs them (`apps/server/src/maps/model.ts`: the same files, inputs and
 * outputs, `MAP_NETS`).
 */
import { MAP_MODELS, MAP_NETS, type MapKind } from '@rawtisserie/pipeline';
import { useEffect, useState } from 'react';
import type { EstimateMap } from '../../api/maps.ts';
import type { MapNet, RenderBackend } from '../renderBackend.ts';
import { netsSupported, runNet } from './nets.ts';

const mapNet =
  (kind: MapKind): MapNet =>
  async (input) => {
    const { data } = await runNet({
      model: MAP_MODELS[kind],
      input: MAP_NETS[kind].input,
      data: input.pixels,
      dims: [1, 3, input.height, input.width],
      output: MAP_NETS[kind].output,
    });
    return data;
  };

/** Estimates `backend`'s open photo's maps here (call it once `netsSupported`). */
export const estimateMapWith =
  (backend: RenderBackend): EstimateMap =>
  (kind) =>
    backend.estimateMap(kind, mapNet(kind));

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

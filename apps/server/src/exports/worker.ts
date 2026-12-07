/**
 * Worker thread for exports rendered on the server (roadmap M6, server exports): develops
 * a version with the WebAssembly pipeline as the browser's export does (raw denoise
 * included, run here on one thread), and stores the file. One photo at a time; the
 * runner stops it when idle, which frees the memory a full-resolution decode takes.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';
import { photoExportInfo } from '@rawtisserie/api';
import {
  type EditParams,
  type PhotoMetadata,
  developerMeasures,
  hasPendingAutoTune,
  resolveAutoTunes,
} from '@rawtisserie/pipeline';
import { Developer, initPipeline } from '@rawtisserie/pipeline/node';
import { config } from '../config.ts';
import { readLut } from '../luts/files.ts';
import { loadExposures } from '../render/exposures.ts';
import { startingRecipe } from '../render/starting.ts';
import { storage } from '../storage/index.ts';
import type { ExportJob, ExportJobResult } from './types.ts';

initPipeline();

interface DenoiseStatus {
  state: 'off' | 'unsupported' | 'needsModel' | 'needsOriginal' | 'pending' | 'ready';
  model?: string;
}

/** The recipe's raw denoise, done here and now (the model read from the image's models). */
async function denoise(dev: Developer, json: string) {
  for (let tries = 0; tries < 3; tries++) {
    const status = JSON.parse(dev.denoiseStatus(json)) as DenoiseStatus;
    if (status.state === 'needsModel' && status.model) {
      // Ids are checked by the pipeline (`denoise-…-vN`): no path in them.
      const bytes = await readFile(path.join(config.denoiseModelsDir, `${path.basename(status.model)}.anselnn`));
      dev.loadDenoiseModel(status.model, bytes);
    } else if (status.state === 'pending') dev.denoiseNow(json);
    else return;
  }
}

async function exportFile(job: ExportJob): Promise<number> {
  const bytes = await storage.read(job.sourceKey);
  if (!bytes) throw new Error('The original is missing');
  const dev = new Developer(bytes);
  try {
    for (const id of job.luts) {
      const lut = await readLut(id);
      if (lut) dev.loadLut(lut);
    }
    await loadExposures(dev, job.exposures);
    let recipe: EditParams | null = job.autoDefaults
      ? await startingRecipe(dev, job.importedEdits, job.userLuts)
      : job.params;
    if (recipe && hasPendingAutoTune(recipe)) recipe = await resolveAutoTunes(recipe, developerMeasures(dev));
    const json = JSON.stringify(recipe ?? {});
    await denoise(dev, json);
    const metadata = JSON.parse(dev.metadata()) as PhotoMetadata;
    const file = dev.renderExport(
      json,
      JSON.stringify(job.options),
      JSON.stringify(photoExportInfo(job.photo, metadata).metadata),
    );
    await storage.put(job.key, file);
    return file.byteLength;
  } finally {
    dev.free();
  }
}

parentPort!.on('message', async (job: ExportJob) => {
  let result: ExportJobResult;
  try {
    result = { jobId: job.jobId, ok: true, size: await exportFile(job) };
  } catch (err) {
    result = { jobId: job.jobId, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  parentPort!.postMessage(result);
});

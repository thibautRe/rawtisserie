/**
 * Worker thread for exports rendered on the server (roadmap M6, server exports): develops
 * a version with the WebAssembly pipeline as the browser's export does (raw denoise
 * included: from the photo's kept denoise, else run here on one thread and handed back to
 * keep, roadmap 3.12), and stores the file. One photo at a time; the
 * runner stops it when idle, which frees the memory a full-resolution decode takes.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';
import { photoExportInfo } from '@rawtisserie/api';
import {
  type EditParams,
  type PhotoMetadata,
  denoiseKeyName,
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
  state: 'off' | 'unsupported' | 'needsModel' | 'pending' | 'ready';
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

/**
 * The recipe's raw denoise: the photo's kept one if it's for this key (it's checked
 * against the photo), else done here and handed back to keep.
 */
async function denoiseOrRead(dev: Developer, json: string, recipe: EditParams | null, job: ExportJob) {
  const key = recipe && denoiseKeyName(recipe);
  if (!key) return {};
  if (job.kept?.key === key) {
    const bytes = await storage.read(job.kept.storageKey);
    try {
      if (bytes) {
        dev.provideKeptDenoise(bytes);
        return { keptRead: true };
      }
    } catch (err) {
      // Damaged, or not this photo's: denoised again (and kept in its place).
      console.warn('A kept raw denoise was refused', err);
    }
  }
  await denoise(dev, json);
  const made = dev.keptDenoise(json);
  return made && made.byteLength <= job.maxKept ? { made: { key, bytes: made } } : {};
}

async function exportFile(job: ExportJob): Promise<Omit<Extract<ExportJobResult, { ok: true }>, 'jobId' | 'ok'>> {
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
    const kept = await denoiseOrRead(dev, json, recipe, job);
    const metadata = JSON.parse(dev.metadata()) as PhotoMetadata;
    const file = dev.renderExport(
      json,
      JSON.stringify(job.options),
      JSON.stringify(photoExportInfo(job.photo, metadata).metadata),
    );
    await storage.put(job.key, file);
    return { size: file.byteLength, ...kept };
  } finally {
    dev.free();
  }
}

parentPort!.on('message', async (job: ExportJob) => {
  let result: ExportJobResult;
  try {
    result = { jobId: job.jobId, ok: true, ...(await exportFile(job)) };
  } catch (err) {
    result = { jobId: job.jobId, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  parentPort!.postMessage(result);
});

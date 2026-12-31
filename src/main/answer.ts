import { readObject } from './json.ts';
import type { JsonObject } from './json.ts';

const maxObjectLength = 64 * 1024;

/** Reads no more than `limit` bytes, whatever the server sends and however small it was packed. */
export async function readAtMost(
  answer: Response,
  limit: number,
): Promise<Buffer<ArrayBuffer> | undefined> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of (answer.body ?? []) as AsyncIterable<Uint8Array>) {
    length += chunk.length;
    if (length > limit) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** The JSON object of an answer, or nothing when it is something else or too long. */
export async function readAnswer(answer: Response): Promise<JsonObject | undefined> {
  const data = await readAtMost(answer, maxObjectLength);
  return data && readObject(data.toString());
}
